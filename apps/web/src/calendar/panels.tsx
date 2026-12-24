// Lazy panels of the calendar [US-032] [US-034] [NFR-002]: `DetailPanel` (T024) and `QuickAddDialog` (T025) are
// loaded on demand, only when an item or a day is opened.
import { lazy } from 'react';

export const DetailPanel = lazy(async () => ({
  default: (await import('./components/DetailPanel.tsx')).DetailPanel,
}));
export const QuickAddDialog = lazy(async () => ({
  default: (await import('./components/QuickAddDialog.tsx')).QuickAddDialog,
}));
