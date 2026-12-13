import { expect, test } from 'bun:test';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { history, isolateHistory, redo, undo } from '@codemirror/commands';
import { commands, diskUpdate, imageAt } from './editor';
import { documentConfig, sourceText } from './line-endings';

test('mixed line endings survive insertion, deletion, undo and redo', () => {
  for (const text of ['first\r\n# title\n\nlast\rend', 'first\n# title\r\n\rlast\nend', 'first\r# title\n\r\nlast\rend']) {
    const config = documentConfig(text);
    let state = EditorState.create({ doc: config.doc, extensions: [config.extensions, history()] });
    expect(state.doc.lines).toBe(5);
    expect(sourceText(state)).toBe(text);
    const from = state.doc.line(2).to;
    state = state.update({ changes: { from, insert: '!' } }).state;
    expect(sourceText(state)).toBe(text.replace('title', 'title!'));
    state = state.update({ changes: { from: state.doc.line(2).to, to: state.doc.line(4).from }, annotations: isolateHistory.of('before') }).state;
    const collapsed = text.replace(/title[\r\n]+last/, 'title!last');
    expect(sourceText(state)).toBe(collapsed);
    undo({ state, dispatch(tr) { state = tr.state; } });
    expect(sourceText(state)).toBe(text.replace('title', 'title!'));
    redo({ state, dispatch(tr) { state = tr.state; } });
    expect(sourceText(state)).toBe(collapsed);
  }
});

test('deleting the text between CR and LF never merges the two lines on reopen', () => {
  for (const original of ['A\nB\rC\nD', 'A\rB\rC\nD', 'A\r\nB\rC\nD']) {
    const config = documentConfig(original);
    let state = EditorState.create({ doc: config.doc, extensions: [config.extensions, history()] });
    state = state.update({ changes: { from: 4, to: 5 } }).state;
    expect(documentConfig(sourceText(state)).doc.eq(state.doc)).toBe(true);
    undo({ state, dispatch(tr) { state = tr.state; } });
    expect(sourceText(state)).toBe(original);
  }
});

test('replacing one separator does not change any of the later separators', () => {
  const config = documentConfig('a\rb\n\nc\r\nd');
  const state = EditorState.create({ doc: config.doc, extensions: config.extensions });
  const edit = state.update({ changes: { from: 3, to: 4, insert: '!' } });
  expect(sourceText(edit.state)).toBe('a\rb!\nc\r\nd');
});

test('a grouped undo restores the newline offsets before the first edit', () => {
  const original = 'a\nb\r\nc';
  const config = documentConfig(original);
  let state = EditorState.create({ doc: config.doc, extensions: [config.extensions, history()] });
  for (const from of [0, 1]) state = state.update({ changes: { from, insert: '!' }, userEvent: 'input.type' }).state;
  undo({ state, dispatch(tr) { state = tr.state; } });
  expect(sourceText(state)).toBe(original);
  redo({ state, dispatch(tr) { state = tr.state; } });
  expect(sourceText(state)).toBe('!!' + original);
});

test('reloading a different line ending style and undoing restores exact bytes', () => {
  const initial = 'a\r\nb\nc', next = 'x\ny\rz';
  const config = documentConfig(initial);
  let state = EditorState.create({ doc: config.doc, extensions: [config.extensions, history()] });
  state = diskUpdate(state, next).state;
  expect(sourceText(state)).toBe(next);
  undo({ state, dispatch(tr) { state = tr.state; } });
  expect(sourceText(state)).toBe(initial);
  redo({ state, dispatch(tr) { state = tr.state; } });
  expect(sourceText(state)).toBe(next);
});

function run(name: string, doc: string, anchor: number, head = anchor) {
  let state = EditorState.create({
    doc, selection: { anchor, head },
    extensions: doc.includes('\r\n') ? EditorState.lineSeparator.of('\r\n') : [],
  });
  commands[name]({ state, dispatch(spec: TransactionSpec) { state = state.update(spec).state; } } as EditorView);
  return state;
}

test('multiline commands preserve the line structure and CRLF on disk', () => {
  for (const command of ['codeblock', 'mathblock', 'hr', 'toc', 'table']) {
    const unix = run(command, 'a\nnext', 1);
    const windows = run(command, 'a\r\nnext', 1);
    expect(windows.doc.lines).toBe(unix.doc.lines);
    expect(windows.sliceDoc()).toBe(unix.sliceDoc().replaceAll('\n', '\r\n'));
    expect(windows.selection.main.head).toBe(unix.selection.main.head);
  }
});

test('quote and list commands skip the untouched line at the selection end', () => {
  for (const name of ['quote', 'ul', 'ol', 'task']) {
    expect(run(name, 'one\ntwo', 0, 4).doc.line(2).text).toBe('two');
    expect(run(name, 'one\ntwo', 4, 0).doc.line(2).text).toBe('two');
    expect(run(name, 'one\ntwo', 4).doc.line(2).text).not.toBe('two');
  }
});

test('image menu edits only the full image, including balanced parentheses and optional titles', () => {
  for (const [source, src] of [
    ['![alt](a(1).png)', 'a(1).png'],
    ['![alt](<a b.png> "image title")', 'a b.png'],
    ['<img src="a.png" alt="alt">', 'a.png'],
  ]) {
    const state = EditorState.create({ doc: 'A ' + source + ' B', extensions: markdown({ base: markdownLanguage }) });
    for (const pos of [2, 2 + source.length]) {
      const image = imageAt(state, pos)!;
      expect(image.src).toBe(src);
      expect(image.alt).toBe('alt');
      expect(state.sliceDoc(image.from, image.to)).toBe(source);
    }
  }
});

test('inserting Markdown on an empty line puts the caret where typing should start', () => {
  for (const name of ['h1', 'h6', 'quote', 'task', 'ul', 'ol']) {
    const state = run(name, 'top\r\n\r\nend', 4);
    const line = state.doc.line(2);
    expect(state.selection.main.head).toBe(line.to);
    expect(state.update(state.replaceSelection('text')).state.sliceDoc()).toBe('top\r\n' + line.text + 'text\r\nend');
  }
  for (const name of ['codeblock', 'mathblock']) {
    const state = run(name, '', 0);
    expect(state.selection.main.head).toBe(state.doc.line(2).from);
  }
});

test('heading respects selection boundaries and a caret inside the existing marker', () => {
  expect(run('h2', 'one\ntwo', 0, 4).sliceDoc()).toBe('## one\ntwo');
  expect(run('h2', '# one', 1).selection.main.head).toBe(3);
  expect(run('h2', 'one', 1).selection.main.head).toBe(4);
});

test('undo after a disk reload only removes the subsequent input', () => {
  let state = EditorState.create({ doc: 'before', extensions: history() });
  state = diskUpdate(state, 'external').state;
  state = state.update({ changes: { from: 4, insert: 'x' }, userEvent: 'input.type' }).state;
  undo({ state, dispatch(tr) { state = tr.state; } });
  expect(state.sliceDoc()).toBe('external');
});

test('a background disk reload maps the selection and retains undo history', () => {
  let state = EditorState.create({ doc: 'old\nend', selection: { anchor: 6 }, extensions: history() });
  state = diskUpdate(state, 'new start\nend').state;
  expect(state.selection.main.head).toBe(12);
  undo({ state, dispatch(tr) { state = tr.state; } });
  expect(state.sliceDoc()).toBe('old\nend');
});

test('HTML image actions cover the whole tag including > inside quoted attributes', () => {
  for (const tag of ['<img alt="a > b" src="real.png">', '<img\n src="real.png"\n alt="text">']) {
    const state = EditorState.create({ doc: tag, extensions: markdown({ base: markdownLanguage }) });
    const img = imageAt(state, 0);
    expect(img?.src).toBe('real.png');
    expect(img?.to).toBe(tag.length);
  }
});

test('image commands read the actual destination and retain the Markdown title', () => {
  const state = EditorState.create({ doc: '![alt](chart\\(1\\).png "My title")', extensions: markdown({ base: markdownLanguage }) });
  expect(imageAt(state, 0)).toMatchObject({ src: 'chart(1).png', title: 'My title' });
});

test('extending a task list preserves completed items and different bullets', () => {
  const doc = '* [X] finished\nplain\n- [x] done';
  expect(run('task', doc, 0, doc.length).sliceDoc()).toBe('* [X] finished\n- [ ] plain\n- [x] done');
});

test('italic toggles independently inside bold text', () => {
  expect(run('italic', '**word**', 2, 6).sliceDoc()).toBe('***word***');
  expect(run('italic', '***word***', 3, 7).sliceDoc()).toBe('**word**');
});

test('heading commands recognize empty markers and up to three spaces of indentation', () => {
  expect(run('h2', '###', 3).sliceDoc()).toBe('## ');
  expect(run('h2', '  # Head', 5).sliceDoc()).toBe('  ## Head');
  expect(run('paragraph', '   ## Heading', 6).sliceDoc()).toBe('   Heading');
  expect(run('h2', '#tag', 3).sliceDoc()).toBe('## #tag');
});
