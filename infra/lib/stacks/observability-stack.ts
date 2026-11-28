// Observability stack: alarms, dashboard, budgets. Depends on Foundation, Data and Api (plan D7). [PFR-019] [NFR-029]
import type { Construct } from 'constructs';
import { AppStack, type AppStackProps } from './app-stack.ts';
import type { ApiStack } from './api-stack.ts';
import type { DataStack } from './data-stack.ts';
import type { FoundationStack } from './foundation-stack.ts';

export interface ObservabilityStackProps extends AppStackProps {
  readonly foundation: FoundationStack;
  readonly data: DataStack;
  readonly api: ApiStack;
}

/** `TruffePetHealth-<Env>-Observability`. Empty skeleton (T012); resources are added by later tasks. */
export class ObservabilityStack extends AppStack {
  public readonly foundation: FoundationStack;
  public readonly data: DataStack;
  public readonly api: ApiStack;

  public constructor(scope: Construct, id: string, props: ObservabilityStackProps) {
    super(scope, id, props);
    this.foundation = props.foundation;
    this.data = props.data;
    this.api = props.api;
  }
}
