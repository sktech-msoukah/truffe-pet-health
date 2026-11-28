// Web stack: web bucket, CloudFront, headers policy; domain mode uses the EdgeCert certificate (T054). [PFR-017]
import type { Construct } from 'constructs';
import { AppStack, type AppStackProps } from './app-stack.ts';
import type { EdgeCertStack } from './edge-cert-stack.ts';

export interface WebStackProps extends AppStackProps {
  /** Certificate stack, present only in domain mode (plan D7: Web needs only EdgeCert). */
  readonly edgeCert?: EdgeCertStack | undefined;
}

/** `TruffePetHealth-<Env>-Web`. Empty skeleton (T012); resources are added by later tasks. */
export class WebStack extends AppStack {
  public readonly edgeCert: EdgeCertStack | undefined;

  public constructor(scope: Construct, id: string, props: WebStackProps) {
    super(scope, id, props);
    this.edgeCert = props.edgeCert;
  }
}
