// Base class of every stack of the app (plan D3 to D7). The app builder computes the stack props
// (name, env, qualifier synthesizer, crossRegionReferences); a stack only receives them.
// [PFR-002] [PFR-005]
import { Stack, type StackProps } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import type { ResolvedConfig } from '../../config/index.ts';

export interface AppStackProps extends StackProps {
  /** Resolved config of the env being synthesised (exactly one env per synth, plan D3). */
  readonly config: ResolvedConfig;
}

export abstract class AppStack extends Stack {
  public readonly config: ResolvedConfig;

  protected constructor(scope: Construct, id: string, props: AppStackProps) {
    const { config, ...stackProps } = props;
    super(scope, id, stackProps);
    this.config = config;
  }
}
