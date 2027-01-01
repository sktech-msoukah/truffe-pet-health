// Dashboard of 005 [FR-042] [FR-043] [FR-044] [FR-045] [FR-046] [FR-047] (CL-16).
// Mirrors DashboardResponse of specs/005-health-records-dashboard/contracts/openapi.yaml.
// Names, photos and species come from GET /v1/pets (003). `trips` (010) and `imports` (007) are reserved optional
// fields, absent in 005; their item schemas are defined by those slices.
import { z } from 'zod';
import { DashboardPendingImportSchema } from './imports.ts';
import { Id26Schema } from './pets.ts';
import { RabiesSlotSchema } from './records.ts';
import { TRAVEL_LIMITS } from '../travel/limits.ts';
import {
  CountryOrTerritorySchema,
  OverallSchema,
  TripLocalDateSchema,
  TripLocalTimeSchema,
  UtcInstantSchema,
} from './travel.ts';
import {
  OccurrenceIdSchema,
  ReminderLocalDateSchema,
  ReminderLocalTimeSchema,
} from './reminders.ts';

/** 010 trip card of `GET /v1/dashboard` (FR-046, CL-23). */
export const DashboardTripSchema = z.strictObject({
  tripId: Id26Schema,
  name: z.string(),
  destination: CountryOrTerritorySchema,
  entryDate: TripLocalDateSchema,
  entryTime: TripLocalTimeSchema.nullable(),
  returnDate: TripLocalDateSchema.nullable(),
  overall: OverallSchema,
  evaluatedAt: UtcInstantSchema,
  petIds: z.array(Id26Schema),
  stale: z.boolean(),
});
export type DashboardTrip = z.infer<typeof DashboardTripSchema>;

export const DASHBOARD_KINDS = ['reminder', 'appointment', 'dose', 'course'] as const;
export const DASHBOARD_CATEGORIES = [
  'vaccination',
  'antiparasitic',
  'medication',
  'appointment',
  'travel',
  'weight',
  'other',
] as const;
export const DASHBOARD_STATES = ['scheduled', 'due_soon', 'due_today', 'overdue'] as const;
export const DASHBOARD_ACTIONS = [
  'done',
  'snooze',
  'open',
  'given',
  'skipped',
  'open_course',
  'complete_appointment',
  'cancel_appointment',
] as const;

export const DASHBOARD_LIMITS = {
  pets: 20,
  needsAttention: 200,
  weeks: 6,
  nextPerPet: 3,
} as const;

export const DashboardItemSchema = z.strictObject({
  id: z.string(),
  kind: z.enum(DASHBOARD_KINDS),
  occurrenceId: OccurrenceIdSchema.optional(),
  seriesId: Id26Schema,
  petId: Id26Schema,
  category: z.enum(DASHBOARD_CATEGORIES),
  title: z.string(),
  dosageText: z.string().optional(),
  dueDate: ReminderLocalDateSchema,
  dueTime: ReminderLocalTimeSchema.optional(),
  state: z.enum(DASHBOARD_STATES),
  snoozedUntil: ReminderLocalDateSchema.optional(),
  recordId: Id26Schema.optional(),
  /** Kind `course` in a week group. */
  doseCount: z.number().int().min(1).optional(),
  projected: z.boolean().optional(),
  version: z.number().int().min(0).optional(),
  actions: z.array(z.enum(DASHBOARD_ACTIONS)),
});
export type DashboardItem = z.infer<typeof DashboardItemSchema>;

export const DashboardPetSchema = z.strictObject({
  petId: Id26Schema,
  rabies: RabiesSlotSchema,
  overdueCount: z.number().int().min(0),
  next: z.array(DashboardItemSchema).max(DASHBOARD_LIMITS.nextPerPet),
});
export type DashboardPet = z.infer<typeof DashboardPetSchema>;

export const DashboardWeekSchema = z.strictObject({
  weekStart: ReminderLocalDateSchema,
  items: z.array(DashboardItemSchema),
});
export type DashboardWeek = z.infer<typeof DashboardWeekSchema>;

export const DashboardResponseSchema = z.strictObject({
  today: ReminderLocalDateSchema,
  pets: z.array(DashboardPetSchema).max(DASHBOARD_LIMITS.pets),
  hasArchivedPets: z.boolean(),
  needsAttention: z.array(DashboardItemSchema).max(DASHBOARD_LIMITS.needsAttention),
  upcoming: z.array(DashboardWeekSchema).max(DASHBOARD_LIMITS.weeks),
  truncated: z.boolean().optional(),
  /** 010 (FR-046, CL-23): at most 3 upcoming trips, soonest first, and the total. */
  trips: z.array(DashboardTripSchema).max(TRAVEL_LIMITS.dashboardTrips).optional(),
  tripsTotal: z.number().int().min(0).optional(),
  /** Reserved for 007 (FR-047). */
  imports: z.array(z.looseObject({})).optional(),
  /** 007 (FR-047, CL-29): imports waiting for review, at most 5, and the total. */
  pendingImports: z.array(DashboardPendingImportSchema).max(5).optional(),
  pendingImportsTotal: z.number().int().min(0).optional(),
});
export type DashboardResponse = z.infer<typeof DashboardResponseSchema>;
