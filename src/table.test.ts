import { expect, test } from 'bun:test';
import { cellSource, editCell, editColumn, formatTable, parseTable } from './table';

test('parseTable reads alignment, escaped pipes and ragged rows', () => {
  const t = parseTable('| a | b \\| c | d |\n|:--|:-:|--:|\n| 1 | `x` |\n 2 | 3 | 4 | 5\n');
  expect(t).toEqual({ align: ['left', 'center', 'right'], rows: [['a', 'b \\| c', 'd'], ['1', '`x`', ''], ['2', '3', '4']] });
});

test('formatTable round-trips', () => {
  const src = '| 功能 | 状态 |\n| --- | :---: |\n| PDF | ✅ |\n|  |  |';
  expect(formatTable(parseTable(src))).toBe(src);
});

test('adding and removing a column preserves escaped pipes, alignment and extra cells', () => {
  const original = 'A  | B\n:----|---:\nx \\| y |  z | extra';
  const added = editColumn(original, 0, true);
  expect(parseTable(added)).toEqual({ align: ['left', '', 'right'], rows: [['A', '', 'B'], ['x \\| y', '', 'z']] });
  expect(editColumn(added, 1, false)).toBe(original);
});

test('cellSource', () => {
  expect(cellSource(' a|b \\| c\nd ')).toBe('a\\|b \\| c d');
});

test('cell editing cannot split a column after an even run of backslashes', () => {
  const cell = cellSource('left\\\\|right');
  const parsed = parseTable('| a | b |\n| --- | --- |\n| ' + cell + ' | stays |');
  expect(parsed.rows[1]).toEqual([cell, 'stays']);
});

test('cell edits preserve delimiters, spacing, escaped pipes and overflow columns', () => {
  expect(editCell('x    |  y | extra', 0, 'new')).toBe('new    |  y | extra');
  expect(editCell('| a \\| b | z  | tail |', 1, 'edit')).toBe('| a \\| b | edit  | tail |');
  expect(editCell('| x |', 2, 'new')).toBe('| x |  | new |');
  for (const line of ['a | b', '| a | b |', 'a|b']) {
    for (const col of [0, 1]) {
      const row = editCell(line, col, '');
      expect(parseTable('A | B\n---|---\n' + row).rows[1]).toEqual(col ? ['a', ''] : ['', 'b']);
    }
  }
});

test('a first cell cannot turn a table row into a different block', () => {
  for (const content of ['# title', '- item', '> quotation', '1. item', '$$math$$', '<div>', '```lang']) {
    const line = editCell('x | y', 0, content);
    expect(line.startsWith('|')).toBe(true);
    expect(parseTable('a|b\n---|---\n' + line).rows[1]).toEqual([content, 'y']);
  }
  expect(editColumn('x | # title | y', 0, false).startsWith('|')).toBe(true);
});

test('structural edits keep a trailing backslash from absorbing a new delimiter', () => {
  const original = 'A | B\n---|---\nx | path\\';
  expect(parseTable(editColumn(original, 1, true)).rows[1]).toEqual(['x', 'path\\', '']);
  expect(parseTable(editColumn(original, 0, false)).rows[1]).toEqual(['path\\']);
});
