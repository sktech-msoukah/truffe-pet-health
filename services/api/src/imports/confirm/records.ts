// Record creation at confirm (007 CL-16, CL-23, FR-214) [FR-143] [FR-214]: the 005 `createRecord` with the idempotency key
// `imp-<importId>-<proposalId>` (the record id derives from it, so two confirms and every resume converge), the import
// origin, and `deferDoseSeries` so a course saved here has no dose series until its reminder proposal is accepted (CL-28).
// Import-created records carry no booster, no recurrence and no linked reminder: reminders are proposals, never silent.
import { RecordCreateSchema, type RecordCreate } from '@truffe-pet-health/shared/api/records';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { InternalError } from '../../platform/errors.ts';
import { validationFailed } from '../../platform/middleware/validate.ts';
import { planAppointment } from '../../records/appointments.ts';
import { createCourse } from '../../records/courses.ts';
import { createRecord, type ImportRecordOrigin } from '../../records/create.ts';
import { mapRecordBody } from '../proposal-body.ts';
import { importRecordKey } from '../reminder-proposals.ts';
import { proposalIdOf } from '../repository.ts';

/** The validated create body of a record proposal (400 with issues on `fields.<name>` when it is not valid any more). */
export function recordBodyOf(proposal: PlainItem, vetContactId?: string): RecordCreate {
  const mapped = mapRecordBody(proposal, vetContactId);
  if (mapped.issues.length > 0 || mapped.body === undefined) throw validationFailed(mapped.issues);
  const parsed = RecordCreateSchema.safeParse(mapped.body);
  if (!parsed.success) throw validationFailed([{ path: ['fields'], code: 'invalid_body' }]);
  return parsed.data;
}

/** Creates the record of an accepted proposal; returns its id (a replay of the same proposal answers the same id). */
export async function saveProposalRecord(input: {
  sub: string;
  importId: string;
  petId: string;
  proposal: PlainItem;
  vetContactId?: string | undefined;
  origin: ImportRecordOrigin;
  now: Date;
  correlationId?: string | undefined;
}): Promise<string> {
  const body = recordBodyOf(input.proposal, input.vetContactId);
  const result = await createRecord(
    {
      sub: input.sub,
      petId: input.petId,
      idempotencyKey: importRecordKey(input.importId, proposalIdOf(input.proposal)),
      body,
      now: input.now,
      origin: input.origin,
      ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
    },
    { createCourse, planAppointment, deferDoseSeries: true },
  );
  const recordId = (result.record as { recordId?: unknown }).recordId;
  if (typeof recordId !== 'string') throw new InternalError();
  return recordId;
}
