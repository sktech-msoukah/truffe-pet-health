// Minimal, safe Markdown renderer for the legal documents [FR-028].
// Handles exactly the subset used by packages/shared/src/legal/content: headings, paragraphs,
// lists, blockquotes, tables, bold, italic, code and http(s)/mailto links. Everything is built
// as React elements from text, so raw HTML is never interpreted (no dangerouslySetInnerHTML).
// A library (react-markdown) can replace it later without changing LegalPage.
import { Fragment, type ReactElement, type ReactNode } from 'react';
import { PageHeading } from '../../app/PageHeading.tsx';

const INLINE = /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;
const SAFE_URL = /^(https?:|mailto:)/i;

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <code key={i}>{part.slice(1, -1)}</code>;
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return <em key={i}>{part.slice(1, -1)}</em>;
    }
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
    if (link) {
      const [, label = '', href = ''] = link;
      return SAFE_URL.test(href) ? (
        <a key={i} href={href} rel="noopener noreferrer">
          {label}
        </a>
      ) : (
        <Fragment key={i}>{label}</Fragment>
      );
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());

const isRule = (line: string): boolean => /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(line);

/** Renders Markdown text; the first `# ` heading becomes the focusable page `h1`. */
export function renderMarkdown(source: string): ReactElement {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const out: ReactNode[] = [];
  let i = 0;
  let key = 0;
  const next = (): number => key++;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = (heading[1] ?? '#').length;
      const text = inline(heading[2] ?? '');
      if (level === 1) out.push(<PageHeading key={next()}>{text}</PageHeading>);
      else if (level === 2) out.push(<h2 key={next()}>{text}</h2>);
      else if (level === 3) out.push(<h3 key={next()}>{text}</h3>);
      else out.push(<h4 key={next()}>{text}</h4>);
      i += 1;
    } else if (line.startsWith('>')) {
      const quoted: string[] = [];
      while (i < lines.length && (lines[i] ?? '').startsWith('>')) {
        quoted.push((lines[i] ?? '').replace(/^>\s?/, ''));
        i += 1;
      }
      out.push(<blockquote key={next()}>{inline(quoted.join(' '))}</blockquote>);
    } else if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i] ?? '')) {
        items.push((lines[i] ?? '').replace(/^\s*([-*]|\d+\.)\s+/, ''));
        i += 1;
      }
      const li = items.map((item, n) => <li key={n}>{inline(item)}</li>);
      out.push(ordered ? <ol key={next()}>{li}</ol> : <ul key={next()}>{li}</ul>);
    } else if (line.trim().startsWith('|') && isRule(lines[i + 1]?.trim() ?? '')) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('|')) {
        rows.push(cells(lines[i] ?? ''));
        i += 1;
      }
      out.push(
        // Scrollable region must be keyboard focusable (axe scrollable-region-focusable).
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        <div className="legal-table" key={next()} role="region" aria-label={head[0]} tabIndex={0}>
          <table>
            <thead>
              <tr>
                {head.map((c, n) => (
                  <th key={n} scope="col">
                    {inline(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>
                  {row.map((c, n) => (
                    <td key={n}>{inline(c)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
    } else {
      const para: string[] = [];
      while (
        i < lines.length &&
        (lines[i] ?? '').trim() !== '' &&
        !/^(#{1,4}\s|>|\s*([-*]|\d+\.)\s|\|)/.test(lines[i] ?? '')
      ) {
        para.push((lines[i] ?? '').trim());
        i += 1;
      }
      if (para.length === 0) {
        para.push(line.trim());
        i += 1;
      }
      out.push(<p key={next()}>{inline(para.join(' '))}</p>);
    }
  }
  return <>{out}</>;
}
