// Quick check page of 010 [US-052] [FR-158] (CL-31): the wizard without saving.
import type { ReactElement } from 'react';
import { TripWizard } from './TripWizard.tsx';

export function QuickCheckPage(): ReactElement {
  return <TripWizard mode="check" />;
}
