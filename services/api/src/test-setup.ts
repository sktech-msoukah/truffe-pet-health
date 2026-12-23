// Vitest setup: the session guard (D6) reads PROFILE on every protected route. Unit tests of other modules
// get an active profile whose tokens are valid from the epoch; session-guard.test.ts passes its own readers.
import { setDefaultProfileReader } from './platform/middleware/session-guard.ts';

setDefaultProfileReader(() =>
  Promise.resolve({
    status: 'active',
    tokensValidAfter: '1970-01-01T00:00:00.000Z',
    // Every document accepted at a far-future seq: the acceptance gate (002 CL-02) never fires in unrelated tests.
    consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
  }),
);
