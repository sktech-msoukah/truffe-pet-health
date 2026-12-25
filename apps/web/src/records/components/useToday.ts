// Today's local date (`YYYY-MM-DD`) in the owner's zone, used for the date bounds of the course and visit forms.
import { todayInZone } from '@truffe-pet-health/shared';
import { useMemo } from 'react';
import { useUserFormat } from '../../account/useUserFormat.ts';

export function useToday(): string {
  const { timeZone } = useUserFormat();
  return useMemo(() => {
    try {
      return todayInZone(timeZone);
    } catch {
      return todayInZone('UTC');
    }
  }, [timeZone]);
}
