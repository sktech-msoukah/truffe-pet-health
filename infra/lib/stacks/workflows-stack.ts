// Workflows stack: EventBridge rules, schedules, state machines of later slices. Depends on Data (plan D7). [PFR-012]
import type { Construct } from 'constructs';
import { AppStack, type AppStackProps } from './app-stack.ts';
import type { DataStack } from './data-stack.ts';

export interface WorkflowsStackProps extends AppStackProps {
  readonly data: DataStack;
}

/** `TruffePetHealth-<Env>-Workflows`. Empty skeleton (T012); resources are added by later tasks. */
export class WorkflowsStack extends AppStack {
  public readonly data: DataStack;

  public constructor(scope: Construct, id: string, props: WorkflowsStackProps) {
    super(scope, id, props);
    this.data = props.data;
  }
}
