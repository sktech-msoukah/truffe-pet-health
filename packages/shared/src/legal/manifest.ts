// Legal document manifest (ADR-0018, spec CL-01) [FR-028] [FR-029] [FR-031] [FR-003].
// Append-only: published text never changes, a new version is a new entry with a higher `seq`.
// The sequence is shared by FR and EN. Pure TypeScript: no Node API (usable from apps/web and Lambdas).
// Hashes are SHA-256 of the file content with line endings normalised to LF (see manifest.test.ts).

export const LEGAL_DOC_TYPES = [
  'terms',
  'privacy',
  'ai-disclaimer',
  'legal-notice',
  'accessibility',
  'disc1',
  'disc2',
] as const;
export type LegalDocType = (typeof LEGAL_DOC_TYPES)[number];

/** Types a user accepts or acknowledges (PROFILE.consents keys). */
export const ACCEPTABLE_DOC_TYPES = ['terms', 'privacy', 'disc1', 'disc2'] as const;
export type AcceptableDocType = (typeof ACCEPTABLE_DOC_TYPES)[number];

export type LegalLang = 'fr' | 'en';

export interface LegalFileRef {
  /** Path relative to `packages/shared/src/legal/`. */
  path: string;
  /** SHA-256 hex of the file (LF line endings). */
  sha256: string;
}

export interface LegalManifestEntry {
  docType: LegalDocType;
  seq: number;
  versionLabel: string;
  /** Material versions gate users and trigger the email campaign (FR-029). */
  material: boolean;
  /** ISO instant from which the version is current. */
  effectiveAt: string;
  /** Markdown files per language (absent for `disc1` and `disc2`). */
  files?: Record<LegalLang, LegalFileRef>;
  /** i18n catalogue key holding the text (disc1 only). */
  catalogueKey?: string;
  /** Parameters interpolated into the catalogue text (disc2: `{processor, region}`, 007 CL-03, 008 CL-16). */
  params?: Record<string, string>;
  /** disc2 only: SHA-256 of `processor id|region` the notice was published for (008 CL-16, D9). */
  processorFingerprint?: string;
}

const EFFECTIVE_SEQ1 = '2026-12-01T00:00:00Z';

const file = (lang: LegalLang, name: string, sha256: string): LegalFileRef => ({
  path: `content/${lang}/${name}.v1.md`,
  sha256,
});

const doc = (
  docType: Exclude<LegalDocType, 'disc1' | 'disc2'>,
  hashes: Record<LegalLang, string>,
): LegalManifestEntry => ({
  docType,
  seq: 1,
  versionLabel: '1',
  material: true,
  effectiveAt: EFFECTIVE_SEQ1,
  files: { fr: file('fr', docType, hashes.fr), en: file('en', docType, hashes.en) },
});

export const LEGAL_MANIFEST: readonly LegalManifestEntry[] = [
  doc('terms', {
    fr: '41419c910353e3a9c1525b0b3a4b7b5e3a664ecd9197a3f5845e11b1d3613512',
    en: 'f1905bdf18d319a8170c0f02961e8b1c07612ff1b18a2575992b0ad4f67ba922',
  }),
  doc('privacy', {
    fr: '625a197aa2504f15d2538383de1fda50930da5eb66a044b28fefcc4d6a48050f',
    en: 'ee9dca28f9098ab9c522a32db135403b75acf078424017869fd9b23fe4aa5bb3',
  }),
  doc('ai-disclaimer', {
    fr: '95ee6160fdd50d7e4e4a92f3061638a95d801a10cef6da5d9d990693a36bd689',
    en: '375ef9f63bf3211b6971b79d7a602737681d9abf62b11e5acf3ebb9d6f08e866',
  }),
  doc('legal-notice', {
    fr: '8be397abdd244f88c94336dd55cea66d385d59047ef5725ea2b873b79c1859c8',
    en: '092bc0f08ca718b1630ce033494796860b9c3e6bfbd7077beef9684074f37ac4',
  }),
  doc('accessibility', {
    fr: 'e81e1804d66c0831fb43c403024721bc1c234d6c9ecc1e0ea46c2bc48e708fd0',
    en: '82583776fbab20a240b8bd8ccf07e24bf2e382dc5ab83c7793c3fb7fb138f3b5',
  }),
  {
    docType: 'disc1',
    seq: 1,
    versionLabel: '1',
    material: true,
    effectiveAt: EFFECTIVE_SEQ1,
    catalogueKey: 'legal.disc1',
  },
  // 007 CL-03 / D15: AI processing notice. Acknowledged on the first import only; never a gate (see resolve.ts).
  {
    docType: 'disc2',
    seq: 1,
    versionLabel: '1',
    material: true,
    effectiveAt: EFFECTIVE_SEQ1,
    catalogueKey: 'legal.disc2',
    // Published literals (append-only): a change of AI_PROCESSOR must fail manifest.test.ts and force a new seq (CL-16).
    params: { processor: 'Amazon Bedrock (Amazon Web Services)', region: 'eu' },
    processorFingerprint: '64a836f415e533d09c31d788e89d2edb0c84bcba25ed97057ec25904c38bbb2d',
  },
];

let override: readonly LegalManifestEntry[] | undefined;

/** Manifest in force (the test override when set). */
export function getManifest(): readonly LegalManifestEntry[] {
  return override ?? LEGAL_MANIFEST;
}

/** TEST ONLY: replaces the manifest (pass `undefined` to restore). Never call outside tests. */
export function setManifestForTests(entries: readonly LegalManifestEntry[] | undefined): void {
  override = entries;
}
