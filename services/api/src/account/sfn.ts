// Starts the `account-purge` Step Functions execution (CL-10 step 5).
import { DescribeExecutionCommand, SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';

export interface PurgeExecution {
  /** Execution name = deletion id (idempotent: a second start with the same name is rejected). */
  name: string;
  input: Record<string, unknown>;
}
export type StartPurge = (execution: PurgeExecution) => Promise<void>;

export const purgeStateMachineArn = (): string => {
  const value = process.env.ACCOUNT_PURGE_STATE_MACHINE_ARN;
  if (!value) throw new Error('Missing environment variable ACCOUNT_PURGE_STATE_MACHINE_ARN');
  return value;
};

let client: SFNClient | undefined;

/** Default starter. `ExecutionAlreadyExists` counts as started. */
export const startPurgeExecution: StartPurge = async ({ name, input }) => {
  client ??= new SFNClient({});
  try {
    await client.send(
      new StartExecutionCommand({
        stateMachineArn: purgeStateMachineArn(),
        name,
        input: JSON.stringify(input),
      }),
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'ExecutionAlreadyExists') return;
    throw error;
  }
};

export type PurgeExecutionStatus =
  'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'TIMED_OUT' | 'ABORTED' | 'ABSENT';
export type DescribePurge = (name: string) => Promise<PurgeExecutionStatus>;

/** Status of the execution called `name` (reconciler, CL-13 c); `ABSENT` when it does not exist. */
export const describePurgeExecution: DescribePurge = async (name) => {
  client ??= new SFNClient({});
  const machineArn = purgeStateMachineArn();
  const executionArn = `${machineArn.replace(':stateMachine:', ':execution:')}:${name}`;
  try {
    const out = await client.send(new DescribeExecutionCommand({ executionArn }));
    return (out.status ?? 'RUNNING') as PurgeExecutionStatus;
  } catch (error) {
    if (error instanceof Error && error.name === 'ExecutionDoesNotExist') return 'ABSENT';
    throw error;
  }
};
