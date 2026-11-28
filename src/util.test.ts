import { expect, test } from 'bun:test';
import { countWords, fuzzy, headings, imgAttrs, resolveSrc, setBaseDir, slug } from './util';

test('resolveSrc', () => {
  setBaseDir('');
  expect(resolveSrc('a.png')).toBe('a.png');
  setBaseDir('/Users/me/笔记');
  expect(resolveSrc('https://x.dev/a.png')).toBe('https://x.dev/a.png');
  expect(resolveSrc('//x.dev/a.png')).toBe('https://x.dev/a.png');
  expect(resolveSrc('assets/a%20b.png')).toBe('img://localhost/Users/me/%E7%AC%94%E8%AE%B0/assets/a%20b.png');
  expect(resolveSrc('../a#1.png')).toBe('img://localhost/Users/me/%E7%AC%94%E8%AE%B0/../a%231.png');
  expect(resolveSrc('file:///tmp/a.png')).toBe('img://localhost/tmp/a.png');
  setBaseDir('C:\\Users\\me\\notes');
  expect(resolveSrc('assets/a%20b.png')).toBe('img://localhost/C%3A/Users/me/notes/assets/a%20b.png');
  expect(resolveSrc('D:\\img\\a.png')).toBe('img://localhost/D%3A/img/a.png');
  expect(resolveSrc('file:///D:/img/a.png')).toBe('img://localhost/D%3A/img/a.png');
});

test('headings skip fenced code and strip inline marks', () => {
  const doc = ['# One', '```sh', '# not a heading', '```', '## **Two** `x` [link](u) ##', '~~~', '### no', '~~~~', '#nope', '###### Six', '', 'Setext *two*', '---', '', '- item', '---', 'Setext one', '==='];
  expect(headings(doc)).toEqual([
    { level: 1, text: 'One', line: 1 },
    { level: 2, text: 'Two x link', line: 5 },
    { level: 6, text: 'Six', line: 10 },
    { level: 2, text: 'Setext two', line: 12 },
    { level: 1, text: 'Setext one', line: 17 },
  ]);
});

test('countWords', () => {
  expect(countWords('你好，world! It’s 2026。')).toBe(6);
  expect(countWords('')).toBe(0);
});

test('slug', () => {
  expect(slug(' Installing the App! ')).toBe('installing-the-app');
  expect(slug('公式与脚注')).toBe('公式与脚注');
  expect(slug('a_b - c')).toBe('a_b---c');
});

test('imgAttrs', () => {
  expect(imgAttrs('<img src="assets/a b.png" alt=\'小图\' width=50%>')).toEqual({ src: 'assets/a b.png', alt: '小图', width: '50%' });
  expect(imgAttrs('<img src=x.png>')).toEqual({ src: 'x.png', alt: '', width: '' });
});

test('fuzzy ranks names by how well the query fits', () => {
  const rank = (q: string, names: string[]) => names.filter((n) => fuzzy(q, n) > -Infinity).sort((a, b) => fuzzy(q, b) - fuzzy(q, a));
  expect(rank('read', ['docs/thread.md', 'README.md', 'read/later/notes.md', 'other.md'])).toEqual(['README.md', 'read/later/notes.md', 'docs/thread.md']);
  expect(fuzzy('xyz', 'README.md')).toBe(-Infinity);
  expect(rank('', ['a.md'])).toEqual(['a.md']);
});
