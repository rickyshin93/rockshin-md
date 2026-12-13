import { expect, test } from 'bun:test';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { commands, linkAt } from './editor';
import { markdownMenu } from './editor-menu';
import { messages as t } from './locales';

test('Markdown examples use the existing format, paragraph and insert commands', () => {
  const entries = markdownMenu({ source: false, empty: true, link: false });
  const items = entries.flatMap(e => e.submenu ?? []);
  expect(items.map(e => e.id).filter(Boolean).sort()).toEqual(
    [...Object.keys(commands).filter(id => id !== 'find'), 'image'].sort());
  const example = (id: string) => items.find(e => e.id === id)!.label;
  expect(example('bold')).toContain('**' + t.syntaxText() + '**');
  expect(example('task')).toContain('- [ ] ');
  expect(example('link')).toContain('](');
  expect(entries.find(e => e.id === 'source')?.label).toBe(t.editSource());
  expect(entries.find(e => e.id === 'edit:cut')?.disabled).toBe(true);
  expect(entries.some(e => e.id === 'edit-link')).toBe(false);
  const selected = markdownMenu({ source: true, empty: false, link: true });
  expect(selected.find(e => e.id === 'source')?.label).toBe(t.livePreview());
  expect(selected.find(e => e.id === 'edit:copy')?.disabled).toBe(false);
  expect(selected[0].id).toBe('edit-link');
});

test('edit link address targets its URL and keeps the label and title', () => {
  const state = EditorState.create({
    doc: 'a [**site**](https://example.org/a(1) "title") here',
    extensions: markdown({ base: markdownLanguage }),
  });
  for (const pos of [5, 20]) {
    const url = linkAt(state, pos)!;
    expect(state.sliceDoc(url.from, url.to)).toBe('https://example.org/a(1)');
    expect(state.update({ changes: { from: url.from, to: url.to, insert: 'new.md' } }).state.sliceDoc())
      .toBe('a [**site**](new.md "title") here');
  }
  expect(linkAt(state, 1)).toBeUndefined();
});
