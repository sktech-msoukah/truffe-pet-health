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
