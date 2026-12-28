// Allowance state shared by the banner, the wizard and the entry points [US-050] [US-067] [FR-148] [FR-149] (CL-06):
// the block (if any) and the "why" text, formatted in the account language and zone.
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../../account/useUserFormat.ts';
import {
  allowanceBlock,
  useImportAllowance,
  type AllowanceBlock,
  type ImportAllowance,
} from './allowance.ts';

export interface AllowanceGate {
  isPending: boolean;
  isError: boolean;
  allowance: ImportAllowance | undefined;
  block: AllowanceBlock | null;
  /** Short reason an import cannot start (disabled actions), or `null` when not blocked. */
  reason: string | null;
}

export function useAllowanceGate(enabled = true): AllowanceGate {
  const { t } = useTranslation('imports');
  const format = useUserFormat();
  const query = useImportAllowance(enabled);
  const allowance = query.data;
  const block = allowanceBlock(allowance);
  let reason: string | null = null;
  if (allowance && block === 'monthly_imports') {
    reason = t('disabledReason.exhausted', { date: format.formatDate(allowance.resetsOn) });
  } else if (allowance && block === 'ai_spend_cap') {
    const resumesOn = allowance.pause?.resumesOn;
    reason = resumesOn
      ? t('disabledReason.pausedUntil', { date: format.formatDate(resumesOn) })
      : t('disabledReason.paused');
  }
  return { isPending: query.isPending, isError: query.isError, allowance, block, reason };
}
