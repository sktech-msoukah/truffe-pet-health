// Api stack: HTTP API, JWT authorizer, platform routes (T050...). Depends on Auth, Data and Web (plan D7). [PFR-013]
import type { Construct } from 'constructs';
import { AppStack, type AppStackProps } from './app-stack.ts';
import type { AuthStack } from './auth-stack.ts';
import type { DataStack } from './data-stack.ts';
import type { WebStack } from './web-stack.ts';

export interface ApiStackProps extends AppStackProps {
  readonly auth: AuthStack;
  readonly data: DataStack;
  /** For the CORS origin in fallback mode (plan D7). */
  readonly web: WebStack;
}

/** `TruffePetHealth-<Env>-Api`. Empty skeleton (T012); resources are added by later tasks. */
export class ApiStack extends AppStack {
  public readonly auth: AuthStack;
  public readonly data: DataStack;
  public readonly web: WebStack;

  public constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);
    this.auth = props.auth;
    this.data = props.data;
    this.web = props.web;
  }
}
