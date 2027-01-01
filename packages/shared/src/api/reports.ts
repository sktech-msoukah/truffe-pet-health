// Health summary PDF request (011) [FR-177] [FR-178]. Mirrors components.schemas.SummaryRequest of
// specs/011-launch-readiness/contracts/openapi.yaml (CL-02).
import { z } from 'zod';
import { SUMMARY_LIMITS } from '../reports/limits.ts';
import { countCodePoints, sanitiseFeedbackText } from '../feedback/limits.ts';

/** FR-177 sections, in the order they are rendered. */
export const SUMMARY_SECTIONS = [
  'identification',
  'conditions',
  'courses',
  'vaccinations',
  'antiparasitics',
  'visits',
  'contacts',
] as const;
export type SummarySection = (typeof SUMMARY_SECTIONS)[number];
export const SummarySectionSchema = z.enum(SUMMARY_SECTIONS);

export const SUMMARY_LANGUAGES = ['fr', 'en'] as const;
export type SummaryLanguage = (typeof SUMMARY_LANGUAGES)[number];

/** Vet visits period in months, or `all`. Default 12. */
export const SUMMARY_VISITS_PERIODS = [3, 6, 12, 24, 'all'] as const;
export type SummaryVisitsPeriod = (typeof SUMMARY_VISITS_PERIODS)[number];
export const DEFAULT_VISITS_PERIOD_MONTHS = 12;
export const VisitsPeriodSchema = z.union([
  z.literal(3),
  z.literal(6),
  z.literal(12),
  z.literal(24),
  z.literal('all'),
]);

function boundedText(min: number, max: number) {
  return z
    .string()
    .transform(sanitiseFeedbackText)
    .pipe(
      z.string().refine((v) => {
        const n = countCodePoints(v);
        return n >= min && n <= max;
      }),
    );
}

export const SummaryOwnerSchema = z.strictObject({
  name: boundedText(1, SUMMARY_LIMITS.ownerNameMax),
  phone: boundedText(SUMMARY_LIMITS.ownerPhoneMin, SUMMARY_LIMITS.ownerPhoneMax),
});

export const SummaryRequestSchema = z.strictObject({
  language: z.enum(SUMMARY_LANGUAGES),
  sections: z
    .array(SummarySectionSchema)
    .min(1)
    .max(SUMMARY_SECTIONS.length)
    .refine((v) => new Set(v).size === v.length, { error: 'duplicate sections' }),
  visitsPeriodMonths: VisitsPeriodSchema.optional(),
  owner: SummaryOwnerSchema.optional(),
});
export type SummaryRequest = z.infer<typeof SummaryRequestSchema>;
