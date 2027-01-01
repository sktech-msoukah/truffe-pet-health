// Vite build of the web shell [PFR-020] [NFR-024] (plan D8, D15).
// - Build target derived from .browserslistrc (NFR-024).
// - Strict CSP (plan D8): no inline script or style is emitted, no asset is inlined
//   as a data: URL, the service worker is registered from an external file.
// - /config.json is a runtime artefact written by deploy.yml (D15): it is never part
//   of the build output nor of the precache. In `vite dev`, /config.json is served
//   from public/config.local.json (git-ignored, see README).
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import browserslistToEsbuild from 'browserslist-to-esbuild';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { APPLE_TOUCH_ICON, THEME_COLOR, webManifest } from './src/pwa/manifest.ts';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/** Runtime config files that must never ship in dist/ (D15). */
const RUNTIME_CONFIG_FILES = ['config.json', 'config.local.json'] as const;

/** Serves public/config.local.json as /config.json in dev and keeps both out of dist/. */
function runtimeConfigPlugin(): Plugin {
  let outDir = path.join(rootDir, 'dist');
  return {
    name: 'truffe-runtime-config',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/config.json', (_req, res) => {
        readFile(path.join(rootDir, 'public', 'config.local.json'), 'utf8')
          .then((body) => {
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Cache-Control', 'no-store');
            res.end(body);
          })
          .catch(() => {
            res.statusCode = 404;
            res.end();
          });
      });
    },
    async closeBundle() {
      await Promise.all(
        RUNTIME_CONFIG_FILES.map((file) => rm(path.join(outDir, file), { force: true })),
      );
    },
  };
}

/**
 * Adds the head tags the manifest cannot carry (T060): theme-color and the iOS
 * apple-touch-icon. Plain tags, no inline script or style (CSP).
 */
function pwaHeadTagsPlugin(): Plugin {
  return {
    name: 'truffe-pwa-head-tags',
    transformIndexHtml() {
      return [
        { tag: 'meta', attrs: { name: 'theme-color', content: THEME_COLOR }, injectTo: 'head' },
        {
          tag: 'link',
          attrs: {
            rel: 'apple-touch-icon',
            sizes: APPLE_TOUCH_ICON.sizes,
            href: APPLE_TOUCH_ICON.src,
          },
          injectTo: 'head',
        },
      ];
    },
  };
}

// Preview/e2e only: the CSP is served by the CloudFront response headers policy in production.
// tests/e2e/playwright.config.ts passes the exact policy of the infra (infra/lib/csp.ts).
const previewCsp = process.env.PREVIEW_CSP;

export default defineConfig({
  root: rootDir,
  preview: previewCsp ? { headers: { 'Content-Security-Policy': previewCsp } } : {},
  plugins: [
    react(),
    runtimeConfigPlugin(),
    pwaHeadTagsPlugin(),
    VitePWA({
      strategies: 'generateSW',
      registerType: 'prompt',
      // `auto`: src/pwa/register-sw.ts imports `virtual:pwa-register`, so no registerSW.js
      // is injected in index.html; never `inline` (CSP).
      injectRegister: 'auto',
      // Manifest (name, lang, colours, icons): src/pwa/manifest.ts (T060).
      manifest: webManifest,
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest,woff2}'],
        globIgnores: RUNTIME_CONFIG_FILES.map((file) => `**/${file}`),
        navigateFallback: '/index.html',
        cleanupOutdatedCaches: true,
        navigationPreload: false,
        // /config.json is network-first with a cached fallback so the app opens offline
        // (FR-039, plan D16). API calls are never cached: no rule matches them.
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname === '/config.json',
            handler: 'NetworkFirst',
            options: {
              cacheName: 'runtime-config',
              networkTimeoutSeconds: 3,
              cacheableResponse: { statuses: [200] },
            },
          },
        ],
      },
    }),
  ],
  build: {
    target: browserslistToEsbuild(undefined, { path: rootDir }),
    // No data: URL assets (CSP font-src 'self').
    assetsInlineLimit: 0,
    // CL-24 / SC-011-007: the entry chunk holds only app code. Stable third-party libraries get
    // their own long-cached chunks, which the browser fetches in parallel with the entry.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vendor-react',
              test: /node_modules[/\\](react|react-dom|scheduler)[/\\]/,
              priority: 40,
            },
            {
              name: 'vendor-router',
              test: /node_modules[/\\](react-router|@remix-run)[/\\]/,
              priority: 30,
            },
            // zod-csp.ts (z.config jitless) lives in the zod chunk: split chunks are evaluated before the
            // entry body, so a config set from the entry runs after other chunks built schemas (CSP eval probe).
            {
              name: 'vendor-zod',
              test: /node_modules[/\\]zod[/\\]|[/\\]platform[/\\]zod-csp\.ts$/,
              priority: 30,
            },
            {
              name: 'vendor-i18n',
              test: /node_modules[/\\](i18next|i18next-icu|react-i18next|intl-messageformat|@formatjs)[/\\]/,
              priority: 30,
            },
            { name: 'vendor-query', test: /node_modules[/\\]@tanstack[/\\]/, priority: 30 },
          ],
        },
      },
    },
  },
});
