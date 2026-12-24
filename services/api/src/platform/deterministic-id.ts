// Deterministic ids from an Idempotency-Key (plan D2, CL-02) [NFR-034].
// The same (sub, scope, key) always yields the same 26-character Crockford base32 id, so a retried create is a
// replay of the same item without any idempotency table. The key is never logged.
import { createHash } from 'node:crypto';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function idFromKey(sub: string, scope: string, key: string): string {
  if (sub === '' || scope === '' || key === '') throw new TypeError('idFromKey: empty input');
  const digest = createHash('sha256').update(`${sub}\n${scope}\n${key}`, 'utf8').digest();
  let bits = 0;
  let acc = 0;
  let out = '';
  for (const byte of digest) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < 26) {
      bits -= 5;
      out += CROCKFORD[(acc >> bits) & 31];
    }
    acc &= (1 << bits) - 1;
    if (out.length === 26) break;
  }
  return out;
}
