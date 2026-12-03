# @truffe-pet-health/web

React 19 + Vite SPA and PWA shell of Truffe (PFR-020, NFR-024).

## Scripts

| Script | What it does |
|---|---|
| `npm run dev -w apps/web` | Vite dev server on `http://localhost:5173` |
| `npm run build -w apps/web` | Production build in `apps/web/dist/` (PWA manifest + Workbox service worker) |
| `npm run preview -w apps/web` | Serves the built `dist/` |
| `npm run lint -w apps/web` / `typecheck` / `test` | ESLint, `tsc --noEmit`, Vitest (jsdom, Testing Library, vitest-axe) |

## Runtime configuration (`/config.json`)

The app reads its configuration at runtime from `/config.json`, validated by
`RuntimeConfigSchema` (`packages/shared/src/config/runtime-config.ts`,
`specs/000-platform-foundation/contracts/runtime-config.schema.json`). One build serves every env.

- **Deployed envs**: `deploy.yml` writes `dist/config.json` from the CDK outputs
  (`scripts/write-runtime-config.ts`) and uploads it with `Cache-Control: no-cache`.
- **Build**: `config.json` and `config.local.json` are **never** part of the build output nor of
  the service-worker precache (removed from `dist/` by `vite.config.ts`).
- **Local development**: create `apps/web/public/config.local.json` (git-ignored). The dev server
  serves it as `/config.json`. Use the public ids of the dev stack outputs (no secret):

```json
{
  "env": "dev",
  "region": "eu-west-1",
  "apiBaseUrl": "https://abc123.execute-api.eu-west-1.amazonaws.com",
  "webUrl": "https://d111111abcdef8.cloudfront.net",
  "cognito": {
    "userPoolId": "eu-west-1_AbCdEf123",
    "userPoolClientId": "1example23456789abcdefghij"
  },
  "appVersion": "local"
}
```

Local development calls the dev API through CORS (`http://localhost:5173` is an allowed origin).

## Constraints

- **CSP** (plan D8): no inline `<script>` or `<style>`, no `style` attributes, no data: URL assets.
  The service worker is registered from an external script (`registerType: 'prompt'`).
- **Browsers** (NFR-024): `.browserslistrc` drives the Vite build target.
- `<html lang>` defaults to `fr` and is updated at runtime by the i18n layer (ICU MessageFormat
  through `i18next-icu`).
