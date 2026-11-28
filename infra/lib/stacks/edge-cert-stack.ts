// EdgeCert stack (us-east-1, domain mode only): the DNS-validated ACM certificate of the web host and nothing else (T064). [PFR-005] [NFR-017]
import type { Construct } from 'constructs';
import { AppStack, type AppStackProps } from './app-stack.ts';

export type EdgeCertStackProps = AppStackProps;

/** `TruffePetHealth-<Env>-EdgeCert`. Empty skeleton (T012); resources are added by later tasks. */
export class EdgeCertStack extends AppStack {
  public constructor(scope: Construct, id: string, props: EdgeCertStackProps) {
    super(scope, id, props);
  }
}
