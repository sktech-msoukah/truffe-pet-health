/** Environment access for the smoke and acceptance suites [PFR-026]. */

export interface SmokeEnv {
  readonly apiUrl: string;
  readonly webUrl: string;
  readonly region: string;
}

export class MissingEnvError extends Error {
  public readonly missing: readonly string[];

  public constructor(missing: readonly string[], hint: string) {
    super(
      `Missing required environment variable(s): ${missing.join(', ')}. ${hint}\n` +
        'These suites run against a deployed environment and cannot run without it.',
    );
    this.name = 'MissingEnvError';
    this.missing = missing;
  }
}

function read(name: string, source: NodeJS.ProcessEnv): string | undefined {
  const value = source[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/** Reads SMOKE_API_URL, SMOKE_WEB_URL and AWS_REGION; throws MissingEnvError listing every absent one. */
export function loadSmokeEnv(source: NodeJS.ProcessEnv = process.env): SmokeEnv {
  const apiUrl = read('SMOKE_API_URL', source);
  const webUrl = read('SMOKE_WEB_URL', source);
  const region = read('AWS_REGION', source);
  const missing: string[] = [];
  if (apiUrl === undefined) missing.push('SMOKE_API_URL');
  if (webUrl === undefined) missing.push('SMOKE_WEB_URL');
  if (region === undefined) missing.push('AWS_REGION');
  if (apiUrl === undefined || webUrl === undefined || region === undefined) {
    throw new MissingEnvError(
      missing,
      'Set them to the deployed dev stack outputs (ApiUrl, WebUrl) and its region.',
    );
  }
  return { apiUrl: stripTrailingSlash(apiUrl), webUrl: stripTrailingSlash(webUrl), region };
}

/** The acceptance suite is opt-in: throws unless RUN_ACCEPTANCE=1, then requires the smoke variables. */
export function loadAcceptanceEnv(source: NodeJS.ProcessEnv = process.env): SmokeEnv {
  if (read('RUN_ACCEPTANCE', source) !== '1') {
    throw new MissingEnvError(
      ['RUN_ACCEPTANCE'],
      'Acceptance tests are opt-in: set RUN_ACCEPTANCE=1 (and the smoke variables) to run them.',
    );
  }
  return loadSmokeEnv(source);
}

// ---------------------------------------------------------------------------------------------------------
// Identity acceptance suite (001, T054, plan D18). Nothing here is secret and no address is hard-coded:
// the QA mailbox comes from ACCEPTANCE_EMAIL_BASE (open question OQ-2), read from the environment only.
// ---------------------------------------------------------------------------------------------------------

/** How a verification code gets confirmed: `admin-confirm` (default, D18) or `file` (manual codes). */
export type CodeSourceName = 'admin-confirm' | 'file';

export interface IdentityAcceptanceEnv extends SmokeEnv {
  /** QA mailbox, e.g. local@domain; users are plus-addressed variants of it. */
  readonly emailBase: string;
  readonly codeSource: CodeSourceName;
  /** Path of the manual code file (JSON `{ "<email>": "<code>" }`), only for `file`. */
  readonly codeFile: string | undefined;
  /** Optional overrides; otherwise read from `<SMOKE_WEB_URL>/config.json` and the naming convention. */
  readonly userPoolId: string | undefined;
  readonly webClientId: string | undefined;
  readonly tableName: string | undefined;
}

/** True only when the opt-in switch is on; used by the suites to skip cleanly (no throw). */
export function isAcceptanceEnabled(source: NodeJS.ProcessEnv = process.env): boolean {
  return read('RUN_ACCEPTANCE', source) === '1';
}

/**
 * Variables of the identity acceptance suite. Throws MissingEnvError (naming every absent variable) when
 * RUN_ACCEPTANCE=1 but the suite cannot work. ACCEPTANCE_CODE_SOURCE: `admin-confirm` (default) or `file`.
 */
export function loadIdentityAcceptanceEnv(
  source: NodeJS.ProcessEnv = process.env,
): IdentityAcceptanceEnv {
  const base = loadAcceptanceEnv(source);
  const emailBase = read('ACCEPTANCE_EMAIL_BASE', source);
  const rawSource = read('ACCEPTANCE_CODE_SOURCE', source) ?? 'admin-confirm';
  if (rawSource !== 'admin-confirm' && rawSource !== 'file') {
    throw new MissingEnvError(
      ['ACCEPTANCE_CODE_SOURCE'],
      `Unknown value "${rawSource}": use "admin-confirm" (default) or "file".`,
    );
  }
  const codeFile = read('ACCEPTANCE_CODE_FILE', source);
  const missing: string[] = [];
  if (emailBase === undefined || !/^[^@\s+]+@[^@\s]+$/.test(emailBase)) {
    missing.push('ACCEPTANCE_EMAIL_BASE (a plain local@domain mailbox without "+")');
  }
  if (rawSource === 'file' && codeFile === undefined) missing.push('ACCEPTANCE_CODE_FILE');
  if (missing.length > 0 || emailBase === undefined) {
    throw new MissingEnvError(
      missing,
      'See tests/acceptance/identity/helpers.ts for the contract.',
    );
  }
  return {
    ...base,
    emailBase,
    codeSource: rawSource,
    codeFile,
    userPoolId: read('ACCEPTANCE_USER_POOL_ID', source),
    webClientId: read('ACCEPTANCE_WEB_CLIENT_ID', source),
    tableName: read('ACCEPTANCE_TABLE_NAME', source),
  };
}
