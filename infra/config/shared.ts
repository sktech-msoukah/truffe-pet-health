// Settings shared by dev and prod (one AWS account, ADR-0016). [PFR-002] [PFR-004]
import type { SharedConfig } from './types.ts';

export const sharedConfig: SharedConfig = {
  project: 'truffe-pet-health',
  // account: unknown yet. Resolution order (plan D4): `-c account` > this value >
  // CDK_DEFAULT_ACCOUNT > dummy 000000000000 (synth only, never deployable).
  region: 'eu-west-1',
  // domain: placeholder, undefined until the owner provides the Route 53 domain (ADR-0014).
  // Set `domain: { name: 'example.org', hostedZoneId: 'Z...' }` here (or pass
  // `-c domainName= -c hostedZoneId=`) following the "Add the domain" section of the runbook
  // `docs/runbooks/platform-foundation.md`. Without it, dev uses the fallback of ADR-0014 §6
  // and the prod synth fails unless `-c allowNoDomain=true`.
  // dmarcReportAddress: optional, used only in domain mode for the DMARC `rua` tag.
  githubOwner: 'sktech-msoukah',
  repo: 'truffe-pet-health',
};
