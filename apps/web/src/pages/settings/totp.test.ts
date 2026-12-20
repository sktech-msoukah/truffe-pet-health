import { describe, expect, it, vi } from 'vitest';
import { buildOtpauthUri, totpIssuer } from './totp.ts';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn() }));

describe('totp', () => {
  it('[US-006] [FR-013] builds the otpauth URI with encoded issuer and email', () => {
    expect(buildOtpauthUri('Truffe dev', 'a+b@x.fr', 'JBSWY3DPEHPK3PXP')).toBe(
      'otpauth://totp/Truffe%20dev:a%2Bb%40x.fr?secret=JBSWY3DPEHPK3PXP&issuer=Truffe%20dev',
    );
  });
  it('[US-006] [FR-013] issuer is Truffe in prod and Truffe dev in dev', () => {
    expect(totpIssuer('prod')).toBe('Truffe');
    expect(totpIssuer('dev')).toBe('Truffe dev');
  });
});
