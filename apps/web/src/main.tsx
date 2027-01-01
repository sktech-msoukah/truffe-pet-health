// Entry point [PLT-03] [PFR-020]: load config → configure Amplify → init steps → render.
// The sequence lives in ./bootstrap.tsx; add startup steps to `init` (one line each).
import './platform/zod-csp.ts'; // must stay the first import (see the file)
import './styles/index.css';
import { bootstrap } from './bootstrap.tsx';
import { initI18n } from './i18n/index.ts';

const container = document.getElementById('root');
if (!container) {
  throw new Error('Root element #root not found');
}

void bootstrap(container, {
  init: [async () => void (await initI18n({ lazy: true }))],
});
