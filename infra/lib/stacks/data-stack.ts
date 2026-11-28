// Data stack: tables, buckets, malware-scan construct (T021, T022...). Depends on Foundation and Web (plan D7). [PFR-006]
import type { Construct } from 'constructs';
import { AppStack, type AppStackProps } from './app-stack.ts';
import type { FoundationStack } from './foundation-stack.ts';
import type { WebStack } from './web-stack.ts';

export interface DataStackProps extends AppStackProps {
  readonly foundation: FoundationStack;
  /** For the fallback CORS origin of the documents bucket (plan D7). */
  readonly web: WebStack;
}

/** `TruffePetHealth-<Env>-Data`. Empty skeleton (T012); resources are added by later tasks. */
export class DataStack extends AppStack {
  public readonly foundation: FoundationStack;
  public readonly web: WebStack;

  public constructor(scope: Construct, id: string, props: DataStackProps) {
    super(scope, id, props);
    this.foundation = props.foundation;
    this.web = props.web;
  }
}
