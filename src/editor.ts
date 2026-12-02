import { messages as t } from './locales';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { forceParsing, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { Compartment, EditorSelection, EditorState, Text } from '@codemirror/state';
import { type Command, Decoration, type DecorationSet, dropCursor, EditorView, keymap, placeholder, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { classHighlighter, tagHighlighter, tags } from '@lezer/highlight';
import { blocks, focusTable, isRefresh } from './blocks';
import { editorCodeLanguage } from './code-language';
import { findKeymap, findSupport, openFind } from './find';
import { preview } from './preview';
import { settings } from './settings';
import { extraSyntax } from './syntax';
import { theme } from './theme';
import { changedText, reuseDocumentHeadings } from './util';

const live = [blocks, preview], mode = new Compartment();
const lineEnding = new Compartment();
const separator = (text: string) => text.includes('\r\n') ? '\r\n' : undefined;

export function updateDiskText(view: EditorView, text: string) {
  const next = separator(text);
  const changes = changedText(view.state.doc, Text.of(text.split(next ?? /\r\n?|\n/)));
  const config = next === view.state.facet(EditorState.lineSeparator) ? undefined
    : lineEnding.reconfigure(next ? EditorState.lineSeparator.of(next) : []);
  view.dispatch({ changes, effects: config });
}

/** Shows the Markdown source as it is, or back in place. */
export function toggleSource(view: EditorView) {
  view.dispatch({ effects: mode.reconfigure(mode.get(view.state) === live ? [] : live) });
  syncMode(view);
}
/** Styles the editor for the mode of the document it shows, which each document has for itself. */
export const syncMode = (view: EditorView) => view.dom.classList.toggle('cm-source', mode.get(view.state) !== live);

/**
 * CodeMirror parses a little past the viewport and stops. The rest is
 * parsed here in slices after typing pauses, so blocks farther down can
 * render ahead of navigation and keep the scrollbar accurate.
 */
const parseAll = ViewPlugin.fromClass(class {
  timer = 0;
  constructor(readonly view: EditorView) { this.schedule(); }
  update(update: ViewUpdate) {
    if (update.docChanged) {
      clearTimeout(this.timer);
      this.timer = 0;
    }
    this.schedule(update.docChanged ? 120 : 40);
  }
  schedule(delay = 40) {
    const { state } = this.view;
    if (this.timer || syntaxTree(state).length >= state.doc.length) return;
    this.timer = setTimeout(() => {
      this.timer = 0;
      forceParsing(this.view, this.view.state.doc.length, 12);
      this.schedule();
    }, delay);
  }
  destroy() { clearTimeout(this.timer); }
});

/**
 * Moves the cursor into the rendered block below or above its line, which
 * the arrow keys would otherwise step over: a table takes the keyboard,
 * any other block shows its source.
 */
const intoBlock = (down: boolean): Command => (view) => {
  const { state } = view, sel = state.selection.main, set = state.field(blocks, false)?.decos;
  if (!set || !sel.empty) return false;
  const line = state.doc.lineAt(sel.head), moved = view.moveVertically(sel, down).head;
  const pos = down ? line.to + 1 : line.from - 1;
  if ((moved >= line.from && moved <= line.to) || pos < 0 || pos > state.doc.length) return false;
  let hit: [number, number] | undefined;
  set.between(pos, pos, (from, to) => { if (from < to) hit = [from, to]; });
  if (!hit) return false;
  const [from, to] = hit;
  const table = [...view.contentDOM.querySelectorAll<HTMLElement>('.cm-block-table')].find((el) => view.posAtDOM(el) === from);
  if (table) focusTable(table, !down);
  else view.dispatch({ selection: { anchor: down ? from : to }, scrollIntoView: true });
  return true;
};

const wrap = (mark: string): Command => (view) => {
  const { doc } = view.state, n = mark.length;
  view.dispatch(view.state.changeByRange(({ from, to }) =>
    doc.sliceString(from - n, from) === mark && doc.sliceString(to, to + n) === mark
      ? { changes: [{ from: from - n, to: from }, { from: to, to: to + n }], range: EditorSelection.range(from - n, to - n) }
      : { changes: [{ from, insert: mark }, { from: to, insert: mark }], range: EditorSelection.range(from + n, to + n) }));
  return true;
};

// Makes the cursor's line a heading of a level, or plain text again: level 0, or the level it has.
const heading = (level: number): Command => (view) => {
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const old = /^#{1,6}[ \t]+|^/.exec(line.text)![0], prefix = !level || old.trim().length === level ? '' : '#'.repeat(level) + ' ';
  view.dispatch({ changes: { from: line.from, to: line.from + old.length, insert: prefix } });
  return true;
};

// Gives the selected lines a quote or list marker in place of the one they have, or takes it away if they all have it.
const marker = /^(\s*)(> ?|[-*+] \[[ xX]\] |[-*+] |\d+[.)] )?/;
const mark = (kind: RegExp, make: (i: number) => string): Command => (view) => {
  const { doc, selection } = view.state, lines = [];
  for (let pos = selection.main.from; pos <= selection.main.to;) {
    const line = doc.lineAt(pos);
    lines.push(line);
    pos = line.to + 1;
  }
  const all = lines.every((l) => kind.test(l.text));
  view.dispatch({ changes: lines.map((l, i) => {
    const m = marker.exec(l.text)!, from = l.from + m[1].length;
    return { from, to: from + (m[2]?.length ?? 0), insert: all ? '' : make(i) };
  }) });
  return true;
};

// Puts a block on lines of its own at the cursor, which goes `caret` characters into it.
const block = (text: string, caret = text.length): Command => (view) => {
  const { doc, selection } = view.state, line = doc.lineAt(selection.main.head), empty = !line.text.trim();
  const filled = (n: number) => n >= 1 && n <= doc.lines && !!doc.line(n).text.trim();
  const before = empty ? (filled(line.number - 1) ? '\n' : '') : '\n\n', from = empty ? line.from : line.to;
  view.dispatch({
    changes: { from, to: line.to, insert: before + text + (filled(line.number + 1) ? '\n' : '') },
    selection: { anchor: from + before.length + caret }, scrollIntoView: true,
  });
  return true;
};

const insertLink: Command = (view) => {
  const { from, to } = view.state.selection.main;
  view.dispatch({ changes: [{ from, insert: '[' }, { from: to, insert: '](url)' }], selection: { anchor: to + 3, head: to + 6 } });
  return true;
};

/** What the menus and the keyboard do to the text. */
export const commands: Record<string, Command> = {
  bold: wrap('**'), italic: wrap('*'), strike: wrap('~~'), code: wrap('`'), link: insertLink,
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((level) => [`h${level}`, heading(level)])),
  paragraph: heading(0),
  quote: mark(/^\s*> ?/, () => '> '),
  ul: mark(/^\s*[-*+] (?!\[[ xX]\] )/, () => '- '),
  ol: mark(/^\s*\d+[.)] /, (i) => `${i + 1}. `),
  task: mark(/^\s*[-*+] \[[ xX]\] /, () => '- [ ] '),
  // The cursor ends below the table, which is then shown as one, ready to be filled in.
  table: (view: EditorView) => block(`| ${t.columnTitle(1)} | ${t.columnTitle(2)} |\n| --- | --- |\n|  |  |\n`)(view),
  codeblock: block('```\n\n```', 3),
  mathblock: block('$$\n\n$$', 3),
  hr: block('---\n'),
  toc: block('[toc]\n'),
  find: openFind,
};

// In focus mode, the lines of the paragraph or list item the cursor is in; the rest is dimmed.
function activeLines(view: EditorView): DecorationSet {
  const { state } = view, head = state.selection.main.head, line = state.doc.lineAt(head);
  let n: SyntaxNode | null = syntaxTree(state).resolveInner(head, -1);
  while (n?.parent && n.parent.name !== 'Document' && n.name !== 'ListItem') n = n.parent;
  const from = n?.parent ? Math.min(n.from, line.from) : line.from, to = n?.parent ? Math.max(n.to, line.to) : line.to;
  const out = [];
  for (const range of view.visibleRanges) {
    for (let pos = Math.max(from, range.from); pos <= Math.min(to, range.to);) {
      const l = state.doc.lineAt(pos);
      out.push(active.range(l.from));
      pos = l.to + 1;
    }
  }
  return Decoration.set(out);
}
const active = Decoration.line({ class: 'cm-active' });
const focusMode = ViewPlugin.fromClass(class {
  private enabled = settings.focus;
  decorations = Decoration.none;
  constructor(view: EditorView) {
    view.dom.classList.toggle('cm-focus-mode', this.enabled);
    if (this.enabled) this.decorations = activeLines(view);
  }
  update(u: ViewUpdate) {
    if (this.enabled !== settings.focus) {
      this.enabled = settings.focus;
      u.view.dom.classList.toggle('cm-focus-mode', this.enabled);
      this.decorations = this.enabled ? activeLines(u.view) : Decoration.none;
      return;
    }
    if (!this.enabled) return;
    if (u.docChanged || u.selectionSet || u.viewportChanged || u.transactions.some((tr) => isRefresh(tr.effects))) this.decorations = activeLines(u.view);
  }
}, { decorations: (v) => v.decorations });

// CodeMirror reads these phrases when constructing its search panel.
const editorMessages = () => [
  placeholder(t.startWriting()),
  EditorState.phrases.of({
    Find: t.find(), Replace: t.replaceWith(), next: t.searchNext(), previous: t.searchPrevious(),
    all: t.searchAll(), 'match case': t.searchMatchCase(), regexp: t.searchRegex(),
    'by word': t.searchWholeWord(), replace: t.replace(), 'replace all': t.replaceAll(), close: t.close(),
    'current match': t.searchCurrent(), 'replaced $ matches': t.searchReplaced(),
    'replaced match on line $': t.searchReplacedLine(), 'on line': t.searchOnLine(),
  }),
];

/** Returns the target of the link at a position, if there is one. */
function linkAt(state: EditorState, pos: number): string | undefined {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    const url = n.name === 'URL' ? n : n.name === 'Link' || n.name === 'Autolink' ? n.getChild('URL') : null;
    if (url) return state.sliceDoc(url.from, url.to);
  }
}

export interface EditorOptions {
  onChange(): void;
  onSelect(): void;
  onImages(files: File[]): void;
  onLink(url: string): void;
}

/**
 * Makes the one editor of a window, and the states it shows: one per
 * document, each with its own text, history and selection.
 */
export function prepareEditor(opts: EditorOptions) {
  const language = new Compartment();
  const requested = new WeakSet<Promise<unknown>>();
  let mounted: EditorView | undefined, reparseQueued = false;
  const watchLanguage = (load: Promise<unknown>) => {
    if (requested.has(load)) return;
    requested.add(load);
    void load.then(() => {
      if (reparseQueued) return;
      reparseQueued = true;
      queueMicrotask(() => {
        reparseQueued = false;
        if (mounted?.dom.isConnected) forceParsing(mounted, mounted.viewport.to, 12);
      });
    }, () => { /* CodeMirror handles failed parser loads. */ });
  };
  const extensions = [
      history(), dropCursor(), findSupport, EditorView.lineWrapping,
      EditorView.contentAttributes.of(() => ({ spellcheck: String(settings.spellcheck), autocorrect: 'off', autocapitalize: 'off' })),
      focusMode,
      markdown({ base: markdownLanguage, codeLanguages: (info) => editorCodeLanguage(info, watchLanguage), extensions: extraSyntax }),
      EditorState.transactionExtender.of((tr) => {
        if (tr.docChanged) reuseDocumentHeadings(tr.startState.doc, tr.newDoc, tr.changes);
        return null;
      }),
      parseAll,
      syntaxHighlighting(classHighlighter),
      syntaxHighlighting(tagHighlighter([{ tag: [tags.processingInstruction, tags.contentSeparator], class: 'tok-mark' }])),
      mode.of(live),
      theme,
      keymap.of([
        // The menus have these keys on macOS; elsewhere a window may have no menu bar.
        { key: 'Mod-b', run: commands.bold }, { key: 'Mod-i', run: commands.italic }, { key: 'Mod-e', run: commands.code },
        { key: 'Mod-Shift-x', run: commands.strike }, { key: 'Mod-k', run: commands.link }, { key: 'Mod-0', run: commands.paragraph },
        ...[1, 2, 3, 4, 5, 6].map((level) => ({ key: `Mod-${level}`, run: commands[`h${level}`] })),
        { key: 'ArrowDown', run: intoBlock(true) }, { key: 'ArrowUp', run: intoBlock(false) },
        ...defaultKeymap, ...historyKeymap, ...findKeymap, indentWithTab,
      ]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) opts.onChange();
        if ((u.selectionSet || u.docChanged) && (!u.startState.selection.main.empty || !u.state.selection.main.empty)) opts.onSelect();
        // Typewriter mode keeps the line being written in the middle of the window.
        if (settings.typewriter && (u.docChanged || u.selectionSet) && u.view.hasFocus) {
          const { view } = u;
          requestAnimationFrame(() => view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'center' }) }));
        }
      }),
      EditorView.domEventHandlers({
        paste(e) {
          const images = [...e.clipboardData?.files ?? []].filter((f) => f.type.startsWith('image/'));
          if (!images.length || e.clipboardData!.getData('text/plain')) return false;
          e.preventDefault();
          opts.onImages(images);
          return true;
        },
        // Dropped files arrive with their paths through onFileDrop; the editor would insert their text.
        drop: (e) => { if (!e.dataTransfer?.files.length) return false; e.preventDefault(); return true; },
        mousedown(e, view) {
          if (!e.metaKey && !e.ctrlKey) return false;
          const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }), url = pos == null ? undefined : linkAt(view.state, pos);
          if (!url) return false;
          e.preventDefault();
          opts.onLink(url);
          return true;
        },
      }),
  ];
  return (parent: HTMLElement, text: string) => {
    let currentLocale = document.documentElement.lang, labels = editorMessages();
    const newState = (text: string) => EditorState.create({
      doc: text,
      // A file with Windows line ends keeps them.
      extensions: [lineEnding.of(separator(text) ? EditorState.lineSeparator.of('\r\n') : []), extensions, language.of(labels)],
    });
    const view = mounted = new EditorView({ parent, state: newState(text) });
    function refreshLocale() {
      const next = document.documentElement.lang;
      if (next !== currentLocale) {
        currentLocale = next;
        labels = editorMessages();
      }
      if (language.get(view.state) === labels) return false;
      view.dispatch({ effects: language.reconfigure(labels) });
      return true;
    }
    return { view, newState, refreshLocale };
  };
}
