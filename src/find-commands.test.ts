import { expect, test } from 'bun:test';
import { EditorState, Transaction } from '@codemirror/state';
import { findPanel } from './find-commands';

test('replacement in a CR-only file preserves line boundaries and separators', () => {
  const state = EditorState.create({ doc: 'a\rb', extensions: [EditorState.lineSeparator.of('\r'), findPanel] });
  const tr = state.update({ changes: { from: 0, to: 1, insert: 'c\nd' }, userEvent: 'input.replace' });
  expect(tr.newDoc.lines).toBe(3);
  expect(tr.state.sliceDoc()).toBe('c\rd\rb');
});

test('replace and replace all produce real lines in CRLF documents', () => {
  const state = EditorState.create({ doc: 'a\r\na', extensions: [EditorState.lineSeparator.of('\r\n'), findPanel] });
  for (const userEvent of ['input.replace', 'input.replace.all']) {
    const change = (from: number) => ({ from, to: from + 1, insert: 'new\nline' });
    const all = userEvent.endsWith('.all');
    const tr = state.update({ changes: all ? [change(0), change(2)] : change(0), userEvent, selection: { anchor: 8 } });
    expect(tr.newDoc.lines).toBe(all ? 4 : 3);
    expect(tr.state.sliceDoc()).toBe('new\r\nline\r\n' + (all ? 'new\r\nline' : 'a'));
    expect(tr.newSelection.main.head).toBe(8);
    expect(tr.annotation(Transaction.userEvent)).toBe(userEvent);
  }
});
