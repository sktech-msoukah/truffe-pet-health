// Starts and describes the `pet-purge` Step Functions execution (CL-12, plan D9). Same pattern as `account/sfn.ts`.
import { DescribeExecutionCommand, SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import type { DescribePurge, PurgeExecution, StartPurge } from '../account/sfn.ts';

export type { DescribePurge, PurgeExecution, StartPurge };

export const petPurgeStateMachineArn = (): string => {
  const value = process.env.PET_PURGE_STATE_MACHINE_ARN;
  if (!value) throw new Error('Missing environment variable PET_PURGE_STATE_MACHINE_ARN');
  return value;
};

let client: SFNClient | undefined;

/** Default starter. `ExecutionAlreadyExists` counts as started (execution name = petId). */
export const startPetPurgeExecution: StartPurge = async ({ name, input }) => {
  client ??= new SFNClient({});
  try {
    await client.send(
      new StartExecutionCommand({
        stateMachineArn: petPurgeStateMachineArn(),
        name,
        input: JSON.stringify(input),
      }),
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'ExecutionAlreadyExists') return;
    throw error;
  }
};

/** Status of the execution called `name` (reconciler, AP 003-M); `ABSENT` when it does not exist. */
export const describePetPurgeExecution: DescribePurge = async (name) => {
  client ??= new SFNClient({});
  const executionArn = `${petPurgeStateMachineArn().replace(':stateMachine:', ':execution:')}:${name}`;
  try {
    const out = await client.send(new DescribeExecutionCommand({ executionArn }));
    return (out.status ?? 'RUNNING') as Awaited<ReturnType<DescribePurge>>;
  } catch (error) {
    if (error instanceof Error && error.name === 'ExecutionDoesNotExist') return 'ABSENT';
    throw error;
  }
};
