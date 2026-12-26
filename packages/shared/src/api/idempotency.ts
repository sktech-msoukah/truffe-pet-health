// Neutral `Idempotency-Key` header schema shared by every create route (004 reminders, 005 records, 006 documents and
// contacts): 16 to 64 URL-safe characters (contract `components/parameters/IdempotencyKey`). Not the 8 to 64 one of api/pets.ts.
import { z } from 'zod';

export const IdempotencyKeyHeaderSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
