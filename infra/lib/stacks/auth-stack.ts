// Auth stack: Cognito user pool, groups, web client (T049). Depends on Messaging and Web (plan D7). [PFR-016]
import type { Construct } from 'constructs';
import { AppStack, type AppStackProps } from './app-stack.ts';
import type { MessagingStack } from './messaging-stack.ts';
import type { WebStack } from './web-stack.ts';

export interface AuthStackProps extends AppStackProps {
  /** SES identity and configuration set for `UserPoolEmail.withSES` (domain mode). */
  readonly messaging: MessagingStack;
  /** For the callback/logout URLs in fallback mode (plan D7). */
  readonly web: WebStack;
}

/** `TruffePetHealth-<Env>-Auth`. Empty skeleton (T012); resources are added by later tasks. */
export class AuthStack extends AppStack {
  public readonly messaging: MessagingStack;
  public readonly web: WebStack;

  public constructor(scope: Construct, id: string, props: AuthStackProps) {
    super(scope, id, props);
    this.messaging = props.messaging;
    this.web = props.web;
  }
}
