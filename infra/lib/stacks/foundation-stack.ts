// Foundation stack: KMS CMK, alarm topic, Scheduler group (T020). No stack dependency. [PFR-008] [PFR-019]
import type { Construct } from 'constructs';
import { AppStack, type AppStackProps } from './app-stack.ts';

export type FoundationStackProps = AppStackProps;

/** `TruffePetHealth-<Env>-Foundation`. Empty skeleton (T012); resources are added by later tasks. */
export class FoundationStack extends AppStack {
  public constructor(scope: Construct, id: string, props: FoundationStackProps) {
    super(scope, id, props);
  }
}
