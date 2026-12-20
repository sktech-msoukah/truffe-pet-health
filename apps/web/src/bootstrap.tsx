// Web app bootstrap [PLT-03] [PFR-020] [NFR-013].
// Order: load and validate /config.json → register the Amplify config (lazy) → optional init steps
// (for example i18n, T058) → render the app. Any failure before render shows the
// bilingual config-error screen with a retry (never a blank page).
import { type RuntimeConfig } from '@truffe-pet-health/shared/config/runtime-config';
import { StrictMode, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App } from './app/App.tsx';
import { setApiBaseUrl } from './api/client.ts';
import { buildAmplifyConfig } from './auth/amplify-config.ts';
import { setAmplifyRuntimeConfig } from './auth/session-core.ts';
import { ConfigErrorScreen, detectBootLang } from './config/ConfigErrorScreen.tsx';
import { loadRuntimeConfig, type RuntimeConfigResult } from './config/runtime-config.ts';
import { captureInstallPrompt } from './pwa/install.ts';
import { registerServiceWorker } from './pwa/register-sw.ts';

/** A startup step run after Amplify is configured and before the first render. */
export type InitStep = (config: RuntimeConfig) => void | Promise<void>;

export interface BootstrapOptions {
  /** Extra startup steps, run in order (for example i18n init). */
  init?: readonly InitStep[];
  /** Overrides the config loader (tests). */
  loadConfig?: () => Promise<RuntimeConfigResult>;
  /** Overrides the root component (tests). */
  renderApp?: (config: RuntimeConfig) => ReactElement;
}

export type BootstrapOutcome = { ok: true; config: RuntimeConfig } | { ok: false };

/**
 * Boots the app into `container`. Resolves once the app or the error screen is
 * rendered; never rejects.
 */
export async function bootstrap(
  container: HTMLElement,
  options: BootstrapOptions = {},
): Promise<BootstrapOutcome> {
  const root = createRoot(container);
  captureInstallPrompt(); // before the first render so `beforeinstallprompt` is not missed (FR-038)
  registerServiceWorker(); // PWA shell (T060); no-op without the Service Worker API
  return start(root, options);
}

async function start(root: Root, options: BootstrapOptions): Promise<BootstrapOutcome> {
  const {
    init = [],
    loadConfig = () => loadRuntimeConfig(),
    renderApp = (config) => <App env={config.env} />,
  } = options;

  try {
    const result = await loadConfig();
    if (!result.ok) {
      console.error('[bootstrap] runtime config unavailable', result.error);
      return showError(root, options);
    }
    // Validates the config now; the Amplify libraries are loaded on first use (NFR-002 LCP).
    buildAmplifyConfig(result.config);
    setAmplifyRuntimeConfig(result.config);
    setApiBaseUrl(result.config.apiBaseUrl);
    for (const step of init) {
      await step(result.config);
    }
    root.render(<StrictMode>{renderApp(result.config)}</StrictMode>);
    return { ok: true, config: result.config };
  } catch (cause) {
    console.error('[bootstrap] startup failed', cause);
    return showError(root, options);
  }
}

function showError(root: Root, options: BootstrapOptions): BootstrapOutcome {
  const retry = (): void => {
    void start(root, options);
  };
  root.render(
    <StrictMode>
      <ConfigErrorScreen lang={detectBootLang()} onRetry={retry} />
    </StrictMode>,
  );
  return { ok: false };
}
