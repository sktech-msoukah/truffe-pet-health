// Test fixtures of the calendar screens (imported by tests only).
import { type CalendarItem } from '@truffe-pet-health/shared/api/reminders';

export const item = (over: Partial<CalendarItem> = {}): CalendarItem => ({
  id: 'o1',
  kind: 'reminder',
  occurrenceId: 'o1',
  petId: 'p1',
  petName: 'Rex',
  petColour: 0,
  category: 'vaccination',
  title: 'Rabies booster',
  dueDate: '2026-12-24',
  dueTime: null,
  state: 'scheduled',
  projected: false,
  recurring: false,
  ...over,
});
