export interface Table { align: string[]; rows: string[][] }

/** Splits a table row at its unescaped pipes. */
function cells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (!s.includes('\\')) {
    const row = s.split('|').map((cell) => cell.trim());
    if (row.at(-1) === '') row.pop();
    return row;
  }
  const out: string[] = [];
  let cell = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) cell += s[i] + s[++i];
    else if (s[i] === '|') { out.push(cell.trim()); cell = ''; }
    else cell += s[i];
  }
  if (cell.trim()) out.push(cell.trim());
  return out;
}

/** Reads a GFM table: its header first, every row as wide as the header. */
export function parseTable(src: string): Table {
  const [head, delim = '', ...body] = src.split(/\r?\n/).filter((l) => l.trim());
  const header = cells(head);
  const marks = cells(delim);
  const fit = (row: string[]) => header.map((_, i) => row[i] ?? '');
  return {
    align: header.map((_, i) => { const m = marks[i] ?? ''; return m.endsWith(':') ? (m.startsWith(':') ? 'center' : 'right') : m.startsWith(':') ? 'left' : ''; }),
    rows: [header, ...body.map((l) => fit(cells(l)))],
  };
}

const delims: Record<string, string> = { '': '---', left: ':---', center: ':---:', right: '---:' };
export const formatTableRow = (cells: string[]) => `| ${cells.join(' | ')} |`;

/** Writes a table as Markdown. */
export function formatTable({ align, rows }: Table): string {
  return [formatTableRow(rows[0]), formatTableRow(align.map((a) => delims[a])), ...rows.slice(1).map(formatTableRow)].join('\n');
}

/** Makes what was typed into a cell a cell's source: one line, its pipes escaped. */
export const cellSource = (text: string) => text.replace(/\s*\n\s*/g, ' ').trim().replace(/\\?\|/g, (m) => (m.length === 2 ? m : '\\|'));
