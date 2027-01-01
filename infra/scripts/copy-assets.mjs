// Copies a folder or a file into a Lambda bundle (afterBundling hook of `AppFunction` `assetCopies`, 011 T030).
//   node copy-assets.mjs <source> <destination>
// One portable `node` call (cmd on Windows, bash on Linux), no shell copy syntax. Fails the synth when the source is
// missing or an empty folder, so a bundle can never ship without its fonts or PDFKit data files.
import { cpSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

const [source, destination] = process.argv.slice(2);
if (!source || !destination) throw new Error('usage: copy-assets.mjs <source> <destination>');
if (!existsSync(source)) throw new Error(`copy-assets: ${source} is missing`);
if (statSync(source).isDirectory()) {
  if (readdirSync(source).length === 0) throw new Error(`copy-assets: ${source} is empty`);
  cpSync(source, destination, { recursive: true });
} else {
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination);
}
console.error(`assets copied: ${source} -> ${destination}`);
