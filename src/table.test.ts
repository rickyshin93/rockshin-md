import { expect, test } from 'bun:test';
import { cellSource, formatTable, parseTable } from './table';

test('parseTable reads alignment, escaped pipes and ragged rows', () => {
  const t = parseTable('| a | b \\| c | d |\n|:--|:-:|--:|\n| 1 | `x` |\n 2 | 3 | 4 | 5\n');
  expect(t).toEqual({ align: ['left', 'center', 'right'], rows: [['a', 'b \\| c', 'd'], ['1', '`x`', ''], ['2', '3', '4']] });
});

test('formatTable round-trips', () => {
  const src = '| 功能 | 状态 |\n| --- | :---: |\n| PDF | ✅ |\n|  |  |';
  expect(formatTable(parseTable(src))).toBe(src);
});

test('cellSource', () => {
  expect(cellSource(' a|b \\| c\nd ')).toBe('a\\|b \\| c d');
});
