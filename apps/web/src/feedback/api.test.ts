import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: client.apiRequest,
}));

import type * as ClientModule from '../api/client.ts';
import { createFeedback, newIdempotencyKey } from './api.ts';

beforeEach(() => client.apiRequest.mockReset());

describe('feedback api', () => {
  it('[FR-211] posts the body with an Idempotency-Key', async () => {
    client.apiRequest.mockResolvedValue({ feedbackId: 'x' });
    const key = newIdempotencyKey();
    const body = { category: 'idea' as const, text: 'Export the calendar' };
    await createFeedback(body, key);
    const [path, options] = client.apiRequest.mock.calls[0] as [
      string,
      { method: string; body: unknown; headers: Record<string, string> },
    ];
    expect(path).toBe('/v1/feedback');
    expect(options.method).toBe('POST');
    expect(options.body).toEqual(body);
    expect(options.headers['idempotency-key']).toBe(key);
    expect(key).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
  });

  it('[FR-211] carries an extraction report with allowPage', async () => {
    client.apiRequest.mockResolvedValue({});
    const body = {
      category: 'extraction_problem' as const,
      text: 'Lot A123B',
      importRef: {
        importId: '01JIIIIIIIIIIIIIIIIIIIIIII',
        proposalId: '01JPPPPPPPPPPPPPPPPPPPPPPP',
        field: 'batch',
        allowPage: false,
      },
    };
    await createFeedback(body, newIdempotencyKey());
    expect((client.apiRequest.mock.calls[0]?.[1] as { body: typeof body }).body.importRef).toEqual(
      body.importRef,
    );
  });
});
