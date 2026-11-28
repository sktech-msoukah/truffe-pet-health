// Messaging stack: SES configuration set and identity (T065). Depends on Foundation (plan D7). [PFR-018]
import type { Construct } from 'constructs';
import { AppStack, type AppStackProps } from './app-stack.ts';
import type { FoundationStack } from './foundation-stack.ts';

export interface MessagingStackProps extends AppStackProps {
  readonly foundation: FoundationStack;
}

/** `TruffePetHealth-<Env>-Messaging`. Empty skeleton (T012); resources are added by later tasks. */
export class MessagingStack extends AppStack {
  public readonly foundation: FoundationStack;

  public constructor(scope: Construct, id: string, props: MessagingStackProps) {
    super(scope, id, props);
    this.foundation = props.foundation;
  }
}
