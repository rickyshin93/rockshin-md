import { messages as t } from './locales';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { forceParsing, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { type ChangeDesc, Compartment, EditorSelection, EditorState, Text } from '@codemirror/state';
import { type Command, Decoration, type DecorationSet, dropCursor, EditorView, keymap, placeholder, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { classHighlighter, tagHighlighter, tags } from '@lezer/highlight';
import { blocks, focusTable, isRefresh } from './blocks';
import { editorCodeLanguage } from './code-language';
import { findKeymap, findSupport, openFind } from './find';
import { preview } from './preview';
import { settings } from './settings';
import { extraSyntax } from './syntax';
import { formatTable } from './table';
import { theme } from './theme';
import { imageTags, imgAttrs, markdownValue, reuseDocumentHeadings } from './util';
import { documentConfig } from './line-endings';
export { diskUpdate } from './line-endings';

const live = [blocks, preview], mode = new Compartment();

export const isSource = (state: EditorState) => mode.get(state) !== live;
/** Shows the Markdown source as it is, or back in place. */
export function toggleSource(view: EditorView) {
  view.dispatch({ effects: mode.reconfigure(isSource(view.state) ? live : []), scrollIntoView: true });
  syncMode(view);
}
/** Styles the editor for the mode of the document it shows, which each document has for itself. */
export const syncMode = (view: EditorView) => view.dom.classList.toggle('cm-source', isSource(view.state));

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
  view.dispatch(view.state.changeByRange(({ from, to }) => {
    const wrapped = (s: string) => doc.sliceString(from - s.length, from) === s && doc.sliceString(to, to + s.length) === s;
    const boldOnly = mark === '*' && wrapped('**') && !wrapped('***');
    return !boldOnly && wrapped(mark)
      ? { changes: [{ from: from - n, to: from }, { from: to, to: to + n }], range: EditorSelection.range(from - n, to - n) }
      : { changes: [{ from, insert: mark }, { from: to, insert: mark }], range: EditorSelection.range(from + n, to + n) };
  }));
  return true;
};

// A caret at the start of the line or inside its old marker belongs after the new one.
function setPrefixes(view: EditorView, changes: { from: number; to: number; insert: string }[]) {
  const { empty, head } = view.state.selection.main, first = changes[0];
  const selection = empty && head <= first.to ? { anchor: first.from + first.insert.length } : undefined;
  view.dispatch({ changes, selection });
}

// Makes the cursor's line a heading of a level, or plain text again: level 0, or the level it has.
const heading = (level: number): Command => (view) => {
  const { head, anchor } = view.state.selection.main;
  const line = view.state.doc.lineAt(head > anchor ? head - 1 : head);
  const indent = /^ {1,3}(?! )/.exec(line.text)?.[0].length ?? 0, from = line.from + indent;
  const old = /^#{1,6}(?:[ \t]+|$)/.exec(line.text.slice(indent))?.[0] ?? '';
  const prefix = !level || old.trim().length === level ? '' : '#'.repeat(level) + ' ';
  setPrefixes(view, [{ from, to: from + old.length, insert: prefix }]);
  return true;
};

// Gives the selected lines a quote or list marker in place of the one they have, or takes it away if they all have it.
const marker = /^(\s*)(> ?|[-*+] \[[ xX]\] |[-*+] |\d+[.)] )?/;
const mark = (kind: RegExp, make: (i: number, old: string) => string): Command => (view) => {
  const { doc, selection } = view.state, lines = [];
  const { from, to } = selection.main;
  for (let pos = from; pos === from || pos < to;) {
    const line = doc.lineAt(pos);
    lines.push(line);
    pos = line.to + 1;
  }
  const all = lines.every((l) => kind.test(l.text));
  setPrefixes(view, lines.map((l, i) => {
    const m = marker.exec(l.text)!, from = l.from + m[1].length;
    const old = m[2] ?? '';
    return { from, to: from + old.length, insert: all ? '' : make(i, old) };
  }));
  return true;
};

// Puts a block on lines of its own at the cursor, which goes `caret` characters into it.
const block = (text: string, caret = text.length): Command => (view) => {
  const { doc, selection } = view.state, line = doc.lineAt(selection.main.head), empty = !line.text.trim();
  const filled = (n: number) => n >= 1 && n <= doc.lines && !!doc.line(n).text.trim();
  const before = empty ? (filled(line.number - 1) ? '\n' : '') : '\n\n', from = empty ? line.from : line.to;
  view.dispatch({
    changes: { from, to: line.to, insert: Text.of((before + text + (filled(line.number + 1) ? '\n' : '')).split('\n')) },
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
  task: mark(/^\s*[-*+] \[[ xX]\] /, (_, old) => old.includes('[') ? old : '- [ ] '),
  // The cursor ends below the table, which is then shown as one, ready to be filled in.
  table: (view) => block(formatTable({ align: ['', ''], rows: [[t.columnTitle(1), t.columnTitle(2)], ['', '']] }) + '\n')(view),
  codeblock: block('```\n\n```', 4),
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
export function linkAt(state: EditorState, pos: number): SyntaxNode | undefined {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    const url = n.name === 'URL' ? n : n.name === 'Link' || n.name === 'Autolink' ? n.getChild('URL') : null;
    if (url) return url;
  }
}

/** A preview replaces its source or sits immediately after it while editing. */
export function imageAt(state: EditorState, pos: number) {
  const { doc } = state, tree = syntaxTree(state);
  for (const side of [1, -1] as const) {
    for (let n: SyntaxNode | null = tree.resolveInner(pos, side); n; n = n.parent) {
      const { from, to } = n;
      if (n.name === 'Image') {
        const url = n.getChild('URL'), [left, right] = n.getChildren('LinkMark');
        if (!url || !right) return;
        const src = markdownValue(doc.sliceString(url.from, url.to).replace(/^<|>$/g, ''));
        const title = n.getChild('LinkTitle');
        return { from, to, src, alt: markdownValue(doc.sliceString(left.to, right.from)), width: '',
          title: title ? markdownValue(doc.sliceString(title.from + 1, title.to - 1)) : undefined };
      }
      if (n.name === 'HTMLTag' && /^<img\b/i.test(doc.sliceString(from, to))) {
        const tag = doc.sliceString(from, to);
        return { from, to, tag, ...imgAttrs(tag) };
      }
      if (n.name === 'HTMLBlock') {
        const tag = doc.sliceString(pos, to).matchAll(imageTags).next().value;
        if (tag?.index === 0) return { from: pos, to: pos + tag[0].length, tag: tag[0], ...imgAttrs(tag[0]) };
      }
    }
  }
}

export interface EditorOptions {
  onChange(changes: ChangeDesc): void;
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
      // With an explicit CR or CRLF separator CodeMirror treats a lone LF as part of a line.
      EditorView.clipboardInputFilter.of((text, state) => state.lineBreak === '\n' ? text : text.replace(/\r\n?|\n/g, state.lineBreak)),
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
        if (u.docChanged) opts.onChange(u.changes);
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
          opts.onLink(markdownValue(view.state.sliceDoc(url.from, url.to)));
          return true;
        },
      }),
  ];
  return (parent: HTMLElement, text: string) => {
    let currentLocale = document.documentElement.lang, labels = editorMessages();
    const newState = (text: string) => {
      const config = documentConfig(text);
      return EditorState.create({
        doc: config.doc,
        extensions: [config.extensions, extensions, language.of(labels)],
      });
    };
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
