// Fixtures of the account settings tests.
export const PREFS = {
  displayName: 'Léa',
  language: 'en',
  timeZone: 'Europe/Paris',
  homeCountry: 'FR',
  notify: {
    emailReminders: true,
    sendTime: '09:00',
    defaultLeadDays: [7, 0],
    weeklyDigest: false,
    importReadyEmails: true,
  },
  version: 3,
};

export const SESSION = {
  sub: '3f1c2a54-8f8e-4a69-9d5b-0c6a4b1d2e3f',
  status: 'active',
  language: 'en',
  timeZone: 'Europe/Paris',
  mfaEnabled: false,
  createdAt: '2026-01-01T10:00:00Z',
  staffRoles: [],
  pendingAcceptances: [],
  mfaResetPending: false,
};
