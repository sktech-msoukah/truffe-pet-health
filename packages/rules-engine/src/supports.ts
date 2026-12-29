// `supportsContent` (spec 009 CL-02, CL-21): can this engine evaluate a rules version document? A version is
// accepted when its `engineMajor` is the engine's and it holds exactly the rule codes the engine knows (no missing
// rule, no unknown one). Publication refuses an incompatible document with `engine_incompatible`.
import { RULE_CODES, type RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { ENGINE_MAJOR } from './version.ts';

export type SupportsContentInput = Pick<RulesVersionContent, 'engineMajor'> & {
  rules: Readonly<Record<string, unknown>>;
};

export function supportsContent(content: SupportsContentInput): boolean {
  if (content.engineMajor !== ENGINE_MAJOR) return false;
  const known: readonly string[] = RULE_CODES;
  const codes = Object.keys(content.rules);
  return codes.length === known.length && codes.every((c) => known.includes(c));
}
