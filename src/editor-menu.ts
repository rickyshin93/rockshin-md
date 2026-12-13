import type { EditorView } from '@codemirror/view';
import { isSource, linkAt } from './editor';
import { messages as t } from './locales';
import { Host, type MenuEntry } from './mygo';

const separator = { id: '', label: '' };
const item = (id: string, name: string, example: string): MenuEntry => ({ id, label: name + '    ' + example });
const editing = (empty: boolean): MenuEntry[] => [
  separator,
  { id: 'edit:cut', label: '', disabled: empty }, { id: 'edit:copy', label: '', disabled: empty },
  { id: 'edit:paste', label: '' }, { id: 'edit:selectAll', label: '' },
];

export function markdownMenu({ source, empty, link }: { source: boolean; empty: boolean; link: boolean }): MenuEntry[] {
  const text = t.syntaxText();
  return [
    ...(link ? [{ id: 'edit-link', label: t.editLinkAddress() }, separator] : []),
    { id: '', label: t.format(), submenu: [
      item('bold', t.bold(), '**' + text + '**'), item('italic', t.italic(), '*' + text + '*'),
      item('strike', t.strike(), '~~' + text + '~~'), item('code', t.inlineCode(), '`' + text + '`'),
    ] },
    { id: '', label: t.paragraph(), submenu: [
      { id: 'paragraph', label: t.bodyText() },
      ...[1, 2, 3, 4, 5, 6].map(level => item('h' + level, t.headingLevel(level), '#'.repeat(level) + ' ' + text)),
      separator, item('quote', t.quote(), '> ' + text), item('ul', t.unorderedList(), '- ' + text),
      item('ol', t.orderedList(), '1. ' + text), item('task', t.taskList(), '- [ ] ' + text),
    ] },
    { id: '', label: t.insert(), submenu: [
      item('link', t.link(), '[' + text + '](url)'), item('image', t.insertImage(), '![' + text + '](url)'),
      separator, item('table', t.table(), '| A | B |'), item('codeblock', t.codeBlock(), '```'),
      item('mathblock', t.mathBlock(), '$$'), item('hr', t.divider(), '---'), item('toc', t.toc(), '[toc]'),
    ] },
    separator, { id: 'source', label: source ? t.livePreview() : t.editSource() },
    ...editing(empty),
  ];
}

export function editHere(view: EditorView, anchor: number, head = anchor) {
  view.dispatch({ selection: { anchor, head }, scrollIntoView: true });
  view.focus();
}

export function installEditorMenu(view: EditorView, active: () => number, run: (action: string) => unknown, report: (error: unknown) => void) {
  // Widgets handle mouse-down themselves. A secondary click must never toggle a task or change a table.
  view.scrollDOM.addEventListener('mousedown', e => {
    if (e.button !== 2 && !(e.button === 0 && e.ctrlKey && navigator.platform.startsWith('Mac'))) return;
    e.stopPropagation();
    if (!e.shiftKey) e.preventDefault();
  }, true);
  // Shift leaves the system menu intact, including over an image with its own menu.
  view.scrollDOM.addEventListener('contextmenu', e => { if (e.shiftKey) e.stopPropagation(); }, true);
  view.scrollDOM.addEventListener('contextmenu', e => { if (!e.defaultPrevented) void open(e).catch(report); });

  async function open(e: MouseEvent) {
    const target = e.target as Element;
    const widget = target.closest('.cm-block, .cm-task, .cm-math, .cm-fn, .cm-hr');
    // CodeMirror's precise hit test returns null on an empty first or last line.
    const pos = widget ? view.posAtDOM(widget) : view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
    e.preventDefault();
    const id = active(), { state } = view, { from, to } = state.selection.main;
    const url = !widget && linkAt(state, pos);
    let entries: MenuEntry[];
    if (widget) {
      entries = [{ id: 'edit-here', label: t.editHere() }, { id: 'source', label: t.editSource() }];
      const cell = target.closest<HTMLElement>('.cm-block-table :is(td, th)');
      if (cell) {
        cell.focus();
        entries.push(...editing(window.getSelection()?.isCollapsed !== false));
      }
    } else {
      // Native cut/copy/paste need the right responder and selection while the menu is open.
      if (pos < from || pos > to) view.dispatch({ selection: { anchor: pos } });
      view.focus();
      entries = markdownMenu({ source: isSource(state), empty: view.state.selection.main.empty, link: !!url });
    }
    const selection = view.state.selection;
    const action = await Host.popup(entries);
    if (!action || active() !== id || view.state.doc !== state.doc || !view.state.selection.eq(selection)) return;
    if (action === 'edit-link' && url) return editHere(view, url.from, url.to);
    if (action === 'edit-here') return editHere(view, pos);
    if (widget && action === 'source') editHere(view, pos);
    return run(action);
  }
}
