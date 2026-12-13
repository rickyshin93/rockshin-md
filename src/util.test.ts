import { expect, test } from 'bun:test';
import { ChangeSet, Text } from '@codemirror/state';
import { changedText, countSelectionWords, countWords, decodeLink, headingIDs, documentHeadings, fuzzy, headings, imagePath, imgAttrs, parentDirectory, withinDirectory, resizeTag, resolveSrc, reuseDocumentHeadings, sameHeadings, scanWordCount, setBaseDir, slug } from './util';

test('disk reload changes use editor offsets for CRLF, inserted lines and empty files', () => {
  const before = Text.of(['first', 'before', 'last']);
  const after = Text.of(['first', 'after', 'last']);
  const change = changedText(before, after);
  expect(change.from).toBe(before.line(2).from);
  expect(change.to).toBe(before.line(2).to);
  const pairs: [Text, Text][] = [
    [before, after], [after, before], [before, Text.empty], [Text.empty, after], [before, before],
    [before, Text.of(['first', '', 'before', 'last', ''])],
    [Text.of(['first', '\n', 'last']), Text.of(['first', '', '', 'last'])],
    [Text.of(['begin', 'second']), Text.of(['beginning', 'second'])],
  ];
  for (const [old, next] of pairs) {
    const changes = ChangeSet.of(changedText(old, next), old.length);
    expect(changes.apply(old).eq(next)).toBe(true);
  }
});

test('resolveSrc', () => {
  setBaseDir('');
  expect(resolveSrc('a.png')).toBe('a.png');
  setBaseDir('/Users/me/笔记');
  expect(resolveSrc('https://x.dev/a.png')).toBe('https://x.dev/a.png');
  expect(resolveSrc('//x.dev/a.png')).toBe('https://x.dev/a.png');
  expect(resolveSrc('assets/a%20b.png')).toBe('img://localhost/Users/me/%E7%AC%94%E8%AE%B0/assets/a%20b.png');
  expect(resolveSrc('../a#1.png')).toBe('img://localhost/Users/me/%E7%AC%94%E8%AE%B0/../a%231.png');
  expect(resolveSrc('file:///tmp/a.png')).toBe('img://localhost/tmp/a.png');
  expect(resolveSrc('assets/100%%20real.png')).toBe('img://localhost/Users/me/%E7%AC%94%E8%AE%B0/assets/100%25%20real.png');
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

test('heading rows can be reused only when labels, levels and jump lines match', () => {
  const before = headings(['# One', '', 'Body', '', '## Two']);
  expect(sameHeadings(before, headings(['# One', '', 'Edited body', '', '## Two']))).toBe(true);
  expect(sameHeadings(before, headings(['# One', '', 'Body', '', '', '## Two']))).toBe(false);
  expect(sameHeadings(before, headings(['# One', '', 'Body', '', '### Two']))).toBe(false);
  expect(sameHeadings(before, headings(['# One', '', 'Body', '', '## New']))).toBe(false);
});

test('heading cache survives ordinary same-line changes across successive edits', () => {
  let doc = Text.of(['# One', 'Body', '~~~', 'code', '~~~', '## Two']);
  const cached = documentHeadings(doc);
  for (const insert of ['new text', 'more text']) {
    const changes = ChangeSet.of([2, 4].map(n => ({ from: doc.line(n).to, insert })), doc.length);
    const next = changes.apply(doc);
    reuseDocumentHeadings(doc, next, changes);
    expect(documentHeadings(next)).toBe(cached);
    doc = next;
  }
});

test('heading cache is invalidated when an edit affects heading syntax or line numbers', () => {
  const doc = Text.of(['# One', 'Body', 'Title', '===', '~~~', '# Hidden', '~~~', '## Two']);
  const cached = documentHeadings(doc);
  const updateLine = (number: number, insert: string) => {
    const { from, to } = doc.line(number);
    return { from, to, insert };
  };
  for (const spec of [
    updateLine(1, '# Renamed'),
    updateLine(3, 'Renamed'),
    updateLine(4, '---'),
    updateLine(5, 'Fence removed'),
    updateLine(7, '~~~ still open'),
    updateLine(2, '# New heading'),
    { from: doc.line(2).from, insert: '\n' },
    { from: doc.line(2).to, to: doc.line(3).from + 1, insert: '\nZ' },
    [updateLine(2, 'New body'), updateLine(8, '### Three')],
  ]) {
    const changes = ChangeSet.of(spec, doc.length);
    const next = changes.apply(doc);
    reuseDocumentHeadings(doc, next, changes);
    expect(documentHeadings(next)).not.toBe(cached);
    expect(documentHeadings(next)).toEqual(headings(next.iterLines()));
  }
});

test('countWords', () => {
  expect(countWords('你好，world! It’s 2026。')).toBe(6);
  expect(countWords('')).toBe(0);
});

test('document word counts reuse unchanged text nodes after line edits', () => {
  const counts = new WeakMap<Text, number>();
  const scan = (doc: Text) => {
    const chunks = scanWordCount(doc, counts);
    let remaining = chunks.next(), leaves = 0;
    while (!remaining.done) {
      leaves++;
      remaining = chunks.next();
    }
    expect(remaining.value).toBe(countWords(doc.toString()));
    return leaves;
  };
  let doc = Text.of(Array.from({ length: 4096 }, (_, line) => line % 3 ? '中文 hello_123 💡 test' : ''));
  const initial = scan(doc);
  expect(initial).toBeGreaterThan(16);
  for (const [from, to, insert] of [
    [doc.line(31).to, doc.line(32).from, Text.empty],
    [doc.line(2018).from, doc.line(2018).from, Text.of(['new 한국어', '', 'paragraph '])],
    [doc.line(4004).from, doc.line(4005).to, Text.of([''])],
  ] as const) {
    doc = doc.replace(from, to, insert);
    expect(scan(doc)).toBeLessThan(initial / 4);
  }
  expect(scan(doc)).toBe(0);
  const longLine = 'Long paragraph '.repeat(8000);
  expect(scan(Text.of([longLine, '', longLine, 'end']))).toBe(4);
});

test('moving either end of a selection gives the same word count as a full scan', () => {
  const doc = Text.of(['alpha中文 🇭🇰 βeta', '费用 _code', '', 'final word']), last = doc.length - 1;
  let previous: ReturnType<typeof countSelectionWords> | undefined;
  for (const [from, to] of [[2, 7], [2, 15], [2, last], [2, last], [5, last], [18, last], [1, last], [1, 16], [0, 9]]) {
    previous = countSelectionWords(doc, from, to, previous);
    expect(previous.count).toBe(countWords(doc.sliceString(from, to)));
  }
  const changed = doc.replace(0, 4, Text.of(['三四五六']));
  expect(countSelectionWords(changed, 0, 9, previous).count).toBe(countWords(changed.sliceString(0, 9)));
});

test('large selections reuse document counts and preserve partial words', () => {
  let doc = Text.of(Array.from({ length: 9000 }, (_, line) => line % 4 ? 'alpha中文 café_901 🇭🇰 fine' : ''));
  const counts = new WeakMap<Text, number>();
  for (const _ of scanWordCount(doc, counts)) { /* Fill the same cache the editor fills. */ }
  let previous: ReturnType<typeof countSelectionWords> | undefined;
  for (let edit = 0; edit < 3; edit++) {
    const length = doc.length;
    for (const [from, to] of [[0, length], [3, length], [3, length - 19], [12, length - 19],
      [doc.line(500).to, doc.line(1500).from], [doc.line(2201).from + 5, doc.line(8777).to - 1]]) {
      previous = countSelectionWords(doc, from, to, previous, counts);
      expect(previous.count).toBe(countWords(doc.sliceString(from, to)));
    }
    const line = doc.line(3201 + edit);
    doc = doc.replace(line.from, line.to, Text.of(['한국어 word_boundary', '', 'tail end']));
  }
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
  const rank = (q: string, names: string[]) => {
    const score = (name: string) => fuzzy(q, name.toLowerCase());
    return names.filter((name) => score(name) > -Infinity).sort((a, b) => score(b) - score(a));
  };
  expect(rank('read', ['docs/thread.md', 'README.md', 'read/later/notes.md', 'other.md'])).toEqual(['README.md', 'read/later/notes.md', 'docs/thread.md']);
  expect(fuzzy('xyz', 'readme.md')).toBe(-Infinity);
  expect(rank('', ['a.md'])).toEqual(['a.md']);
});

test('Latin text cannot absorb adjacent CJK characters into one word', () => {
  expect(countWords('Hello中文2026世界')).toBe(6);
  expect(countWords('中文Hello世界2026')).toBe(6);
});

test('a closing fence cannot become a Setext heading', () => {
  expect(headings(['~~~', '# in code', '~~~', '---', 'Next', '==='])).toEqual([{ level: 1, line: 5, text: 'Next' }]);
});

test('a relative image path survives Markdown delimiters and percent encoding', () => {
  const encoded = imagePath('assets/a(1) #2%?.png');
  expect(encoded).toBe('assets/a%281%29%20%232%25%3F.png');
  setBaseDir('/tmp');
  expect(resolveSrc(encoded)).toBe('img://localhost/tmp/assets/a(1)%20%232%25%3F.png');
});

test('sidebar paths recognize drive roots and exact path boundaries', () => {
  expect(parentDirectory('C:\\notes\\topic\\file.md')).toBe('C:\\notes\\topic');
  expect(parentDirectory('C:\\notes')).toBe('C:\\');
  expect(parentDirectory('C:\\')).toBe('C:\\');
  expect(withinDirectory('C:\\', 'C:\\notes')).toBe(true);
  expect(withinDirectory('C:\\notes', 'C:\\notes\\topic')).toBe(true);
  expect(withinDirectory('C:\\notes', 'C:\\notes-old')).toBe(false);
  expect(parentDirectory('/file.md')).toBe('/');
  expect(parentDirectory('/')).toBe('/');
  expect(withinDirectory('/', '/notes')).toBe(true);
  expect(withinDirectory('/notes', '/notes-old')).toBe(false);
});

test('heading anchors count duplicates and avoid explicit IDs', () => {
  const id = headingIDs(['user-content-intro-1']);
  expect(['Intro', 'Intro!', '中文', 'Intro'].map(id)).toEqual(['user-content-intro', 'user-content-intro-2', 'user-content-中文', 'user-content-intro-3']);
});

test('links can mix literal percent signs with UTF-8 URI escapes', () => {
  expect(decodeLink('100%%20%E4%B8%AD.md')).toBe('100% 中.md');
  expect(decodeLink('100%.md')).toBe('100%.md');
  expect(decodeLink('%FF.md')).toBe('%FF.md');
});

test('heading labels strip emphasis but preserve literal underscores in names', () => {
  expect(headings(['# _Setup_ __guide__ snake_case foo_bar_baz']).map(h => h.text)).toEqual(['Setup guide snake_case foo_bar_baz']);
});

test('image attributes do not match text inside quotes', () => {
  expect(imgAttrs('<img alt="a src=other.png width=50%" width="30%" src="real.png">')).toEqual({
    src: 'real.png', alt: 'a src=other.png width=50%', width: '30%',
  });
});

test('resizing an HTML image preserves its caption and custom attributes', () => {
  const tag = '<img src="x&amp;y.png" alt="width=50%" title="a > b" loading="lazy" />';
  const resized = resizeTag(tag, '50');
  expect(imgAttrs(resized)).toEqual({ src: 'x&y.png', alt: 'width=50%', width: '50%' });
  expect(resizeTag(resizeTag(resized, '33'), '100')).toBe(tag);
});

test('math contents are excluded from the outline and editing a delimiter invalidates the cache', () => {
  const lines = ['$$', '# hidden', '$$', '', '# real'];
  const before = Text.of(lines);
  expect(documentHeadings(before)).toEqual([{ line: 5, level: 1, text: 'real' }]);
  const changes = ChangeSet.of({ from: 0, to: 2, insert: 'plain' }, before.length);
  const after = changes.apply(before);
  reuseDocumentHeadings(before, after, changes);
  expect(documentHeadings(after)).toEqual([{ line: 2, level: 1, text: 'hidden' }]);
});

test('outline labels match nested links, inline HTML and common entities', () => {
  const list = headings(['# Read [this](a(1).md) now', '## A <em>test</em>', '### A &amp; B', '# ![Chart](a.png)']);
  expect(list.map(h => h.text)).toEqual(['Read this now', 'A test', 'A & B', 'Chart']);
});

test('the outline recognizes formatted Setext labels but not code lines or empty ATX headings', () => {
  const list = headings(['# ###', '', '**Strong**', '---', '', '    code', '---', '', '- item', '---', '', '# Real']);
  expect(list).toEqual([{ level: 2, text: 'Strong', line: 3 }, { level: 1, text: 'Real', line: 12 }]);
});
