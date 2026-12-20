import { type RuntimeConfig } from '@truffe-pet-health/shared/config/runtime-config';
import { resources } from '@truffe-pet-health/shared/i18n';
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Amplify } from 'aws-amplify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureAmplify } from './auth/session-core.ts';
import { bootstrap } from './bootstrap.tsx';
import { type RuntimeConfigResult } from './config/runtime-config.ts';

// The PWA registration (T060) is covered by its own tests; keep the bootstrap suite
// independent from the `virtual:pwa-register` module.
vi.mock('./pwa/register-sw.ts', () => ({ registerServiceWorker: vi.fn() }));

const CONFIG: RuntimeConfig = {
  env: 'dev',
  region: 'eu-west-1',
  apiBaseUrl: 'https://abc123.execute-api.eu-west-1.amazonaws.com',
  webUrl: 'https://d111111abcdef8.cloudfront.net',
  cognito: {
    userPoolId: 'eu-west-1_AbCdEf123',
    userPoolClientId: '1example23456789abcdefghij',
  },
  appVersion: 'local',
};

const FAILURE: RuntimeConfigResult = {
  ok: false,
  error: { kind: 'http', status: 404, message: 'Unexpected HTTP status 404' },
};

let container: HTMLElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
});

afterEach(() => {
  container.remove();
});

describe('bootstrap', () => {
  it('[PLT-03] [PFR-020] loads config, registers the Amplify config (lazy), runs init steps, then renders the app', async () => {
    const order: string[] = [];
    const configure = vi.spyOn(Amplify, 'configure').mockImplementation(() => undefined);
    const loadConfig = vi.fn(() => {
      order.push('config');
      return Promise.resolve<RuntimeConfigResult>({ ok: true, config: CONFIG });
    });
    const initStep = vi.fn(() => {
      order.push('init');
    });

    const outcome = await act(() =>
      bootstrap(container, {
        loadConfig,
        init: [initStep],
        renderApp: () => <main>app ready</main>,
      }),
    );

    expect(outcome).toEqual({ ok: true, config: CONFIG });
    expect(order).toEqual(['config', 'init']);
    // NFR-002: Amplify stays out of the first paint; it is configured on first use.
    expect(configure).not.toHaveBeenCalled();
    await ensureAmplify();
    expect(configure).toHaveBeenCalledTimes(1);
    expect(initStep).toHaveBeenCalledWith(CONFIG);
    expect(screen.getByText('app ready')).toBeInTheDocument();
  });

  it('[PLT-03] [PFR-020] shows the config-error screen instead of a blank page and retries', async () => {
    vi.spyOn(Amplify, 'configure').mockImplementation(() => undefined);
    const loadConfig = vi
      .fn<() => Promise<RuntimeConfigResult>>()
      .mockResolvedValueOnce(FAILURE)
      .mockResolvedValueOnce({ ok: true, config: CONFIG });

    const outcome = await act(() =>
      bootstrap(container, { loadConfig, renderApp: () => <main>app ready</main> }),
    );

    expect(outcome).toEqual({ ok: false });
    const en = resources.en.common.configError;
    expect(screen.getByRole('alert')).toHaveTextContent(en.title);

    await userEvent.setup().click(screen.getByRole('button', { name: en.retry }));

    expect(await screen.findByText('app ready')).toBeInTheDocument();
    expect(loadConfig).toHaveBeenCalledTimes(2);
  });

  it('[PLT-03] [PFR-020] shows the config-error screen when a startup step throws', async () => {
    vi.spyOn(Amplify, 'configure').mockImplementation(() => undefined);

    const outcome = await act(() =>
      bootstrap(container, {
        loadConfig: () => Promise.resolve({ ok: true, config: CONFIG }),
        init: [
          () => {
            throw new Error('boom');
          },
        ],
      }),
    );

    expect(outcome).toEqual({ ok: false });
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
