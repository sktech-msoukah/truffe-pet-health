// Installs prebuilt linux-arm64 native modules into a Lambda bundle WITHOUT Docker (plan D5, R-1, T028).
//
// Called by the `afterBundling` command hook of `AppFunction` (`nodeModules`):
//   node install-native-modules.mjs <outputDir> <name@version> [<name@version> ...]
//
// `npm ci` (the CDK default for `nodeModules`) cannot take `--os/--cpu`, and the root lockfile does not
// match a one-dependency package.json, so the modules are installed here with
// `npm ci --os=linux --cpu=arm64 --libc=glibc --omit=dev --ignore-scripts` against a lockfile SUBSET cut from
// the root package-lock.json (the module and its whole dependency closure, same versions, integrity and
// paths as the tree the tests and the audit ran on; CR2-02). The install is cached in the OS temp folder per spec set, then
// copied into the bundle, so repeated synths are fast and work offline after the first run.
// The script fails (so `cdk synth` fails) when the arm64 binary is missing or a foreign one is present.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

/** Files that must exist after the install, per top-level module (relative to `node_modules`). */
const REQUIRED = {
  sharp: [
    /^@img\/sharp-linux-arm64\/lib\/sharp-linux-arm64-[\d.]+\.node$/,
    /^@img\/sharp-libvips-linux-arm64\/lib\/libvips-cpp\.so/,
  ],
  // 006 R-1: PDF pages are drawn by pdfjs on a native canvas (arm64 glibc addon).
  '@napi-rs/canvas': [/^@napi-rs\/canvas-linux-arm64-gnu\/[^/]+\.node$/],
  // pdfjs loads its worker, fonts, cmaps and wasm by path at run time: they must ship with the module.
  'pdfjs-dist': [
    /^pdfjs-dist\/legacy\/build\/pdf\.mjs$/,
    /^pdfjs-dist\/legacy\/build\/pdf\.worker\.mjs$/,
    /^pdfjs-dist\/standard_fonts\/[^/]+/,
    /^pdfjs-dist\/cmaps\/[^/]+/,
    /^pdfjs-dist\/wasm\/[^/]+\.wasm$/,
  ],
};
/** Packages that must NOT be present (binaries of another platform would bloat and break nothing, but flag a bad install). */
const FORBIDDEN = [
  /^@img\/sharp-(win32|darwin|linux-x64|linuxmusl|linux-arm$|libvips-(win32|darwin|linux-x64|linuxmusl|linux-arm$))/,
  /^@napi-rs\/canvas-(win32|darwin|android|linux-x64|linux-arm-|linux-riscv64|linux-arm64-musl)/,
];

function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

export function verify(nodeModulesDir, names) {
  const problems = [];
  const files = existsSync(nodeModulesDir) ? listFiles(nodeModulesDir) : [];
  for (const name of names) {
    for (const re of REQUIRED[name] ?? []) {
      if (!files.some((f) => re.test(f)))
        problems.push(`missing linux-arm64 binary matching ${re} for "${name}"`);
    }
  }
  for (const scope of ['@img', '@napi-rs']) {
    const scopeDir = path.join(nodeModulesDir, scope);
    const dirs = existsSync(scopeDir) ? readdirSync(scopeDir) : [];
    for (const d of dirs) {
      if (FORBIDDEN.some((re) => re.test(`${scope}/${d}`)))
        problems.push(`foreign-platform package installed: ${scope}/${d}`);
    }
  }
  return problems;
}

/**
 * Supply-chain check (CR-12): every package npm installed (hidden lockfile `.package-lock.json` holds the
 * `integrity` of each downloaded tarball) must carry the same version and `integrity` as the root
 * package-lock.json, which is what the unit tests and CI audit ran against.
 */
export function verifyIntegrity(nodeModulesDir, rootLockFile) {
  const problems = [];
  const hiddenFile = path.join(nodeModulesDir, '.package-lock.json');
  if (!existsSync(hiddenFile)) return [`missing ${hiddenFile}: cannot verify integrity`];
  const installed = JSON.parse(readFileSync(hiddenFile, 'utf8')).packages ?? {};
  const root = JSON.parse(readFileSync(rootLockFile, 'utf8')).packages ?? {};
  const keys = Object.keys(installed).filter((k) => k.startsWith('node_modules/'));
  if (!keys.some((k) => k.startsWith('node_modules/@img/sharp-linux-arm64')))
    problems.push('integrity: @img/sharp-linux-arm64 is not in the installed lockfile');
  if (!keys.some((k) => k.startsWith('node_modules/@img/sharp-libvips-linux-arm64')))
    problems.push('integrity: @img/sharp-libvips-linux-arm64 is not in the installed lockfile');
  // The canvas binary is required only when the bundle asked for @napi-rs/canvas.
  if (
    keys.some((k) => k === 'node_modules/@napi-rs/canvas') &&
    !keys.some((k) => k.startsWith('node_modules/@napi-rs/canvas-linux-arm64-gnu'))
  )
    problems.push('integrity: @napi-rs/canvas-linux-arm64-gnu is not in the installed lockfile');
  for (const key of keys) {
    const got = installed[key];
    // Same name@version anywhere in the root lockfile (hoisting differs between the two trees).
    const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const same = Object.entries(root).filter(
      ([k, v]) => k.endsWith(`node_modules/${name}`) && v.version === got.version,
    );
    if (!got.integrity || same.length === 0 || !same.some(([, v]) => v.integrity === got.integrity))
      problems.push(
        `integrity mismatch for ${name}@${String(got.version)} against the root lockfile`,
      );
  }
  return problems;
}

const ROOT_LOCK = fileURLToPath(new URL('../../package-lock.json', import.meta.url));

/**
 * Cuts a lockfile subset (lockfileVersion 3) holding `names` and their dependency closure, with the paths,
 * versions and integrity of the root lockfile. Resolution follows node: nested `node_modules` first, then
 * the parent levels. Throws when a required dependency is missing from the root lockfile.
 */
export function lockSubset(rootLock, names) {
  const all = rootLock.packages ?? {};
  const packages = {};
  const resolve = (fromPath, dep) => {
    let base = fromPath;
    for (;;) {
      const candidate = `${base}${base === '' ? '' : '/'}node_modules/${dep}`;
      if (all[candidate]) return candidate;
      if (base === '') return undefined;
      const at = base.lastIndexOf('/node_modules/');
      base = at === -1 ? '' : base.slice(0, at);
    }
  };
  const visit = (key) => {
    if (packages[key]) return;
    const entry = { ...all[key] };
    // The subset is a production install: drop the dev/peer flags of the root lock.
    delete entry.dev;
    delete entry.devOptional;
    delete entry.peer;
    packages[key] = entry;
    const deps = {
      ...entry.dependencies,
      ...entry.optionalDependencies,
      ...entry.peerDependencies,
    };
    for (const dep of Object.keys(deps)) {
      const found = resolve(key, dep);
      if (found) visit(found);
      else if (
        !(entry.optionalDependencies && dep in entry.optionalDependencies) &&
        !entry.peerDependenciesMeta?.[dep]?.optional
      )
        throw new Error(`lock subset: "${dep}" required by ${key} is not in the root lockfile`);
    }
  };
  const rootDeps = {};
  for (const name of names) {
    const key = `node_modules/${name}`;
    if (!all[key]) throw new Error(`lock subset: ${name} is not in the root lockfile`);
    rootDeps[name] = all[key].version;
    visit(key);
  }
  return {
    name: 'native-modules',
    lockfileVersion: 3,
    requires: true,
    packages: { '': { name: 'native-modules', dependencies: rootDeps }, ...packages },
  };
}

function main() {
  const [outputDir, ...specs] = process.argv.slice(2);
  if (!outputDir || specs.length === 0)
    throw new Error('usage: install-native-modules.mjs <outputDir> <name@version>...');
  const names = specs.map((s) => s.slice(0, s.lastIndexOf('@')));
  const key = createHash('sha256')
    .update(specs.join('|') + '|linux-arm64-glibc')
    .digest('hex')
    .slice(0, 16);
  const cache = path.join(tmpdir(), `truffe-native-modules-${key}`);

  if (verify(path.join(cache, 'node_modules'), names).length > 0) {
    const work = `${cache}.tmp-${process.pid}`;
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    const dependencies = Object.fromEntries(
      specs.map((s) => [s.slice(0, s.lastIndexOf('@')), s.slice(s.lastIndexOf('@') + 1)]),
    );
    const subset = lockSubset(JSON.parse(readFileSync(ROOT_LOCK, 'utf8')), names);
    for (const [name, spec] of Object.entries(dependencies)) {
      if (subset.packages[`node_modules/${name}`]?.version !== spec)
        throw new Error(`${name}@${spec} differs from the root lockfile version`);
    }
    writeFileSync(
      path.join(work, 'package.json'),
      JSON.stringify({ name: 'native-modules', private: true, dependencies }),
    );
    writeFileSync(path.join(work, 'package-lock.json'), JSON.stringify(subset));
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const args = [
      'ci',
      '--os=linux',
      '--cpu=arm64',
      '--libc=glibc',
      '--omit=dev',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--loglevel=error',
    ];
    const result = spawnSync(npm, args, {
      cwd: work,
      stdio: ['ignore', 2, 2],
      shell: process.platform === 'win32',
      timeout: 300_000,
    });
    if (result.status !== 0)
      throw new Error(`npm ci failed (status ${String(result.status)}) for ${specs.join(', ')}`);
    rmSync(cache, { recursive: true, force: true });
    renameSync(work, cache);
  }

  cpSync(path.join(cache, 'node_modules'), path.join(outputDir, 'node_modules'), {
    recursive: true,
  });
  const problems = [
    ...verify(path.join(outputDir, 'node_modules'), names),
    ...verifyIntegrity(path.join(outputDir, 'node_modules'), ROOT_LOCK),
  ];
  if (problems.length > 0)
    throw new Error(`native modules check failed in ${outputDir}: ${problems.join('; ')}`);
  console.error(`native modules ready (linux-arm64): ${specs.join(', ')}`);
}

if (
  import.meta.url === new URL(process.argv[1] ?? '', 'file:///').href ||
  process.argv[1]?.endsWith('install-native-modules.mjs')
)
  main();
