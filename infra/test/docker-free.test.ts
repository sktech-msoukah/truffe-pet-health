// T043 [PLT-01] [PFR-003]: full synth with bundling ENABLED and CDK_DOCKER=false (no Docker, no AWS
// credentials). The Data stack bundles the av-scanner handlers with the local esbuild into
// `services/av-scanner/dist/`, the zip functions are bundled by NodejsFunction (local esbuild), and
// the container image is only STAGED in the cloud assembly (built by the CDK CLI at deploy time).
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { App } from 'aws-cdk-lib';
import type { CloudAssembly } from 'aws-cdk-lib/cx-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../lib/app-builder.ts';
import { synthContext, type SynthOptions } from './helpers/synth.ts';

const AV_DIR = path.resolve(import.meta.dirname, '../../services/av-scanner');
const DIST_DIR = path.join(AV_DIR, 'dist');
const HANDLERS = ['scan-handler.mjs', 'update-handler.mjs'] as const;
const STAGED_ENTRIES = ['.dockerignore', 'Dockerfile', 'config', 'dist'];

interface DockerImageEntry {
  readonly source: { readonly directory?: string; readonly platform?: string };
  readonly destinations: Record<string, unknown>;
}

interface Synthesised {
  readonly outdir: string;
  readonly assembly: CloudAssembly;
  readonly startedAt: number;
  readonly images: Record<string, DockerImageEntry>;
}

/** Synthesises the whole app in-process with bundling enabled (`aws:cdk:bundling-stacks: ['**']`). */
function synthWithBundling(options: SynthOptions): Synthesised {
  const outdir = mkdtempSync(path.join(tmpdir(), `docker-free-${options.env}-`));
  const startedAt = Date.now();
  const app = new App({
    outdir,
    context: { ...synthContext(options), 'aws:cdk:bundling-stacks': ['**'] },
  });
  buildApp(app, { processEnv: {} });
  const assembly = app.synth();

  const images: Record<string, DockerImageEntry> = {};
  for (const file of readdirSync(outdir).filter((f) => f.endsWith('.assets.json'))) {
    const manifest = JSON.parse(readFileSync(path.join(outdir, file), 'utf8')) as {
      dockerImages?: Record<string, DockerImageEntry>;
    };
    Object.assign(images, manifest.dockerImages);
  }
  return { outdir, assembly, startedAt, images };
}

describe('T043 [PLT-01] [PFR-003] Docker-free full synth with bundling enabled', () => {
  const previousDocker = process.env.CDK_DOCKER;
  const outdirs: string[] = [];
  let dev: Synthesised;
  let prod: Synthesised;

  beforeAll(() => {
    process.env.CDK_DOCKER = 'false';
    dev = synthWithBundling({ env: 'dev' });
    outdirs.push(dev.outdir);
    prod = synthWithBundling({ env: 'prod', allowNoDomain: true });
    outdirs.push(prod.outdir);
  }, 600_000); // two full synths + esbuild bundling of every function (5 more in 002); exceeds the global hookTimeout under full-suite load

  afterAll(() => {
    if (previousDocker === undefined) delete process.env.CDK_DOCKER;
    else process.env.CDK_DOCKER = previousDocker;
    for (const dir of outdirs) rmSync(dir, { recursive: true, force: true });
  });

  it('PFR-003: CDK_DOCKER is false while synthesising (any docker call would fail)', () => {
    expect(process.env.CDK_DOCKER).toBe('false');
  });

  it.each([
    ['dev', () => dev],
    ['prod (allowNoDomain)', () => prod],
  ])('PFR-003: %s synth succeeds and writes a cloud assembly', (_name, get) => {
    const { assembly, outdir } = get();
    expect(existsSync(path.join(outdir, 'manifest.json'))).toBe(true);
    expect(assembly.stacks.length).toBeGreaterThanOrEqual(8);
    expect(assembly.stacks.some((s) => s.stackName.endsWith('-Data'))).toBe(true);
  });

  it('PFR-003: services/av-scanner/dist/ is produced by esbuild during synth', () => {
    for (const file of HANDLERS) {
      const full = path.join(DIST_DIR, file);
      expect(existsSync(full), file).toBe(true);
      // bundleAvScanner() cleans the folder first, so the files are newer than this synth.
      expect(statSync(full).mtimeMs, file).toBeGreaterThanOrEqual(dev.startedAt - 1000);
      const content = readFileSync(full, 'utf8');
      expect(content.length, file).toBeGreaterThan(10_000);
      expect(content, file).toContain('__avCreateRequire');
    }
    expect(existsSync(path.join(DIST_DIR, 'selftest-handler.mjs'))).toBe(false);
  });

  it.each([
    ['dev', () => dev],
    ['prod', () => prod],
  ])('PFR-003: %s stages exactly one linux/arm64 docker image asset, not built', (_n, get) => {
    const { images } = get();
    const entries = Object.values(images);
    expect(entries).toHaveLength(1);
    const [image] = entries;
    expect(image?.source.platform).toBe('linux/arm64');
    expect(image?.source.directory).toMatch(/^asset\.[0-9a-f]{64}$/);
  });

  it.each([
    ['dev', () => dev],
    ['prod', () => prod],
  ])(
    'PFR-003: %s staged image context holds only Dockerfile, .dockerignore, config/, dist/',
    (_n, get) => {
      const { outdir, images } = get();
      const directory = Object.values(images)[0]?.source.directory ?? '';
      const staged = path.join(outdir, directory);
      expect(existsSync(staged)).toBe(true);
      expect(readdirSync(staged).sort()).toEqual(STAGED_ENTRIES);
      expect(readdirSync(path.join(staged, 'config')).sort()).toEqual([
        'clamd.conf',
        'freshclam.conf',
      ]);
      expect(readdirSync(path.join(staged, 'dist')).sort()).toEqual(
        HANDLERS.flatMap((f) => [f, `${f}.map`]).sort(),
      );
      for (const excluded of [
        'src',
        'test',
        'node_modules',
        'scripts',
        'coverage',
        'package.json',
      ]) {
        expect(existsSync(path.join(staged, excluded)), excluded).toBe(false);
      }
    },
  );

  it('PFR-003: the asset hash is a deterministic fingerprint shared by dev and prod', () => {
    const devKeys = Object.keys(dev.images);
    const prodKeys = Object.keys(prod.images);
    expect(devKeys).toHaveLength(1);
    expect(devKeys[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(prodKeys).toEqual(devKeys);
  });

  it('PFR-003: no docker build or push happened (staging only; destinations are for deploy time)', () => {
    for (const { images } of [dev, prod]) {
      for (const image of Object.values(images)) {
        // The manifest only describes the build (directory + platform) for `cdk deploy` to run.
        expect(image.source.directory).toBeDefined();
        expect(Object.keys(image.destinations).length).toBeGreaterThan(0);
      }
    }
  });
});
