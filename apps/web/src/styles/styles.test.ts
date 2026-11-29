import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const stylesDir = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(stylesDir, '..');
const css = (file: string): string => readFileSync(path.join(stylesDir, file), 'utf8');
const allCss = readdirSync(stylesDir)
  .filter((file) => file.endsWith('.css'))
  .map(css)
  .join('\n');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx') ? [full] : [];
  });
}

describe('styles', () => {
  it('[PLT-03] [PFR-020] defines the .visually-hidden clip pattern used by live regions', () => {
    const rule = /\.visually-hidden\s*\{([^}]*)\}/.exec(css('base.css'))?.[1] ?? '';
    expect(rule).toMatch(/position:\s*absolute/);
    expect(rule).toMatch(/width:\s*1px/);
    expect(rule).toMatch(/height:\s*1px/);
    expect(rule).toMatch(/overflow:\s*hidden/);
    expect(rule).toMatch(/clip:\s*rect\(0, 0, 0, 0\)/);
    expect(rule).toMatch(/clip-path:\s*inset\(50%\)/);
    expect(rule).toMatch(/white-space:\s*nowrap/);
  });

  it('[PLT-03] [PFR-020] [NFR-022] has light/dark tokens, reduced motion, focus-visible and 44 px targets', () => {
    expect(css('tokens.css')).toMatch(/@media \(prefers-color-scheme: dark\)/);
    expect(css('tokens.css')).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(css('tokens.css')).toMatch(/--target-min:\s*44px/);
    expect(css('base.css')).toMatch(/:focus-visible\s*\{/);
    expect(css('base.css')).toMatch(/min-width:\s*320px/);
    expect(allCss).toMatch(/min-height:\s*var\(--target-min\)/);
  });

  it('[PLT-03] [PFR-020] [NFR-009] index.css imports every stylesheet', () => {
    const index = css('index.css');
    for (const file of ['tokens.css', 'base.css', 'layout.css', 'components.css']) {
      expect(index).toContain(`@import './${file}';`);
    }
  });

  it('[PLT-03] [PFR-020] [NFR-009] no component uses inline styles (CSP style-src self)', () => {
    for (const file of sourceFiles(srcDir)) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/\bstyle=\{/);
    }
  });
});
