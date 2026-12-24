// Installs prebuilt linux-arm64 native modules into a Lambda bundle WITHOUT Docker (plan D5, R-1, T028).
//
// Called by the `afterBundling` command hook of `AppFunction` (`nodeModules`):
//   node install-native-modules.mjs <outputDir> <name@version> [<name@version> ...]
//
// `npm ci` (the CDK default for `nodeModules`) cannot take `--os/--cpu`, and the root lockfile does not
// match a one-dependency package.json, so the modules are installed here with
// `npm install --os=linux --cpu=arm64 --libc=glibc --omit=dev --ignore-scripts` (exact versions taken from
// the root lockfile by the construct). The install is cached in the OS temp folder per spec set, then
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
};
/** Packages that must NOT be present (binaries of another platform would bloat and break nothing, but flag a bad install). */
const FORBIDDEN = [
  /^@img\/sharp-(win32|darwin|linux-x64|linuxmusl|linux-arm$|libvips-(win32|darwin|linux-x64|linuxmusl|linux-arm$))/,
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
  const dirs =
    existsSync(nodeModulesDir) && existsSync(path.join(nodeModulesDir, '@img'))
      ? readdirSync(path.join(nodeModulesDir, '@img'))
      : [];
  for (const d of dirs) {
    if (FORBIDDEN.some((re) => re.test(`@img/${d}`)))
      problems.push(`foreign-platform package installed: @img/${d}`);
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
    writeFileSync(
      path.join(work, 'package.json'),
      JSON.stringify({ name: 'native-modules', private: true, dependencies }),
    );
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const args = [
      'install',
      '--os=linux',
      '--cpu=arm64',
      '--libc=glibc',
      '--omit=dev',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--no-package-lock',
      '--loglevel=error',
    ];
    const result = spawnSync(npm, args, {
      cwd: work,
      stdio: ['ignore', 2, 2],
      shell: process.platform === 'win32',
      timeout: 300_000,
    });
    if (result.status !== 0)
      throw new Error(
        `npm install failed (status ${String(result.status)}) for ${specs.join(', ')}`,
      );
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
