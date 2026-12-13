export interface Table { align: string[]; rows: string[][] }

/** Keep original cell whitespace, including any empty fields outside the edge pipes. */
function fields(line: string): string[] {
  if (!line.includes('\\')) return line.split('|');
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') i++;
    else if (line[i] === '|') {
      parts.push(line.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(line.slice(start));
  return parts;
}

function cells(line: string) {
  const row = fields(line).map((s) => s.trim());
  if (row[0] === '') row.shift();
  if (row.at(-1) === '') row.pop();
  return row;
}

/** An empty first or last cell needs an outer pipe, as does a single-column table. */
function editFields(line: string, edit: (row: string[]) => void) {
  const row = fields(line);
  const left = row[0].trim() ? undefined : row.shift();
  const right = row.at(-1)?.trim() ? undefined : row.pop();
  edit(row);
  const single = row.length === 1;
  // Without an outer pipe a heading, list, quote or fence ends the table.
  const startsBlock = /^\s*(?:#{1,6}(?:\s|$)|(?:[-+*]|\d+[.)])\s|>|<|\$\$|~{3}|`{3})/;
  if (left !== undefined || single || !row[0]?.trim() || startsBlock.test(row[0])) row.unshift(left ?? '');
  if (right !== undefined || single || !row.at(-1)?.trim()) row.push(right ?? '');
  // A bare final backslash can acquire a separator when a column is added
  // or a single remaining column is enclosed in outer pipes.
  for (let i = 0; i + 1 < row.length; i++) {
    if (row[i].endsWith('\\') && /\\+$/.exec(row[i])![0].length % 2) row[i] += ' ';
  }
  return row.join('|');
}

export function editCell(line: string, col: number, text: string) {
  return editFields(line, (row) => {
    while (row.length <= col) row.push('  ');
    const old = row[col], content = old.trim();
    const from = old.length - old.trimStart().length;
    row[col] = content && text
      ? old.slice(0, from) + text + old.slice(from + content.length)
      : ' ' + text + ' ';
  });
}

export function editColumn(src: string, col: number, add: boolean) {
  return src.split('\n').map((line, i) => editFields(line, (row) => {
    if (add) {
      while (row.length <= col) row.push('  ');
      row.splice(col + 1, 0, i === 1 ? ' --- ' : '  ');
    } else row.splice(col, 1);
  })).join('\n');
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
export const cellSource = (text: string) => text.replace(/\s*\n\s*/g, ' ').trim().replace(/\\*\|/g, (m) => m.length % 2 ? '\\' + m : m);
