// Test helper [NFR-006]: every command sent to the mocked DocumentClient must be free of bare DynamoDB reserved
// words (lesson of 003). Call it in an `afterEach`, or at the end of a test:
//   afterEach(() => expectAllCommandsSafe(ddbMock));
import { assertSafeExpressions } from '../platform/ddb-reserved.ts';

/** The part of an `aws-sdk-client-mock` stub that the helper needs. */
export interface CallRecorder {
  calls(): readonly { args: readonly unknown[] }[];
}

/** Throws (with the command name and the offending tokens) when a recorded command is unsafe. */
export const expectAllCommandsSafe = (mock: CallRecorder): void => {
  for (const call of mock.calls()) assertSafeExpressions(call.args[0]);
};
