import { messages as t } from './locales';
import { redo, undo } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { type EditorState, type Range, RangeSet, RangeValue, StateEffect, StateField, Text, type Transaction } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { cachedMermaid, loadMarkdown, markdownRenderer, renderMath, renderMermaid } from './render';
import { texOf } from './syntax';
import { cellSource, editCell, editColumn, formatTableRow, parseTable, type Table } from './table';
import { documentHeadings, type Heading, imageTags, sameHeadings } from './util';

const refresh = StateEffect.define<null>();
/** Changes when what widgets show depends on something besides their source: the theme, the document's folder. */
export let epoch = 0;
export const isRefresh = (effects: readonly StateEffect<unknown>[]) => effects.some((e) => e.is(refresh));
export const refreshWidgets = (view: EditorView) => { epoch++; view.dispatch({ effects: refresh.of(null) }); };

const isDark = () => matchMedia('(prefers-color-scheme: dark)').matches;
const heights = new Map<string, number>();
const jobs = new WeakMap<HTMLElement, { timer?: number }>(), sources = new WeakMap<HTMLElement, string>();
const shownDiagrams = new WeakMap<HTMLElement, string>();
const tocHeadings = new WeakMap<HTMLElement, readonly Heading[]>();

/** Puts the cursor on a line and the line at the top of the window. */
export function gotoLine(view: EditorView, line: number) {
  const pos = view.state.doc.line(line).from;
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 16 }) });
  view.focus();
}

/** A click may land before the debounced outline refresh after an edit. */
export function gotoHeading(view: EditorView, items: readonly Heading[], index: number) {
  const current = documentHeadings(view.state.doc), target = items[index];
  if (current === items) return gotoLine(view, target.line);
  const same = (h: Heading) => h.level === target.level && h.text === target.text;
  const occurrence = items.slice(0, index).filter(same).length;
  const next = current.filter(same)[occurrence];
  if (next) gotoLine(view, next.line);
}

/** Lists the document's headings in the element of a `[toc]`, each a jump to its heading. */
function fillToc(el: HTMLElement, view: EditorView) {
  const items = documentHeadings(view.state.doc);
  const previous = tocHeadings.get(el);
  if (items.length && sameHeadings(previous, items)) return false;
  tocHeadings.set(el, items);
  if (!items.length) {
    const message = t.emptyToc();
    if (previous?.length === 0 && el.textContent === message) return false;
    el.textContent = message;
    return true;
  }
  let top = Infinity;
  for (const h of items) top = Math.min(top, h.level);
  const rows = document.createDocumentFragment();
  for (const [index, h] of items.entries()) {
    const a = Object.assign(document.createElement('a'), { textContent: h.text });
    a.style.paddingLeft = `${(h.level - top) * 1.4}em`;
    a.onclick = () => gotoHeading(view, items, index);
    rows.append(a);
  }
  el.replaceChildren(rows);
  return true;
}
/** Brings the tables of contents on screen up to date with the headings. */
export function refreshTocs(view: EditorView) {
  let changed = false;
  for (const el of view.dom.querySelectorAll<HTMLElement>('.cm-block-toc')) {
    if (fillToc(el, view)) changed = true;
  }
  if (changed) view.requestMeasure();
}

/** A rendered block that stands in for its source: a diagram, math, HTML, a table of contents. A click shows the source. */
class BlockWidget extends WidgetType {
  constructor(readonly kind: 'mermaid' | 'math' | 'html' | 'toc', readonly src: string, readonly epoch: number) { super(); }
  eq(o: BlockWidget) { return o.kind === this.kind && o.src === this.src && o.epoch === this.epoch; }
  get estimatedHeight() { return heights.get(this.src) ?? -1; }

  toDOM(view: EditorView) {
    const el = document.createElement('div');
    el.className = `cm-block cm-block-${this.kind}`;
    el.addEventListener('mousedown', (e) => {
      if ((e.target as Element).closest('a, summary')) return;
      e.preventDefault();
      view.dispatch({ selection: { anchor: view.posAtDOM(el) } });
      view.focus();
    });
    // An image in rendered HTML has the menu images have: the window is told where its tag is.
    el.addEventListener('contextmenu', (e) => {
      const img = (e.target as Element).closest('img');
      if (!img) return;
      const src = (sources.get(el) ?? '').replace(/<!--[\s\S]*?-->/g, comment => ' '.repeat(comment.length));
      const tags = [...src.matchAll(imageTags)], images = [...el.querySelectorAll('img')];
      const tag = tags.length === images.length && tags[images.indexOf(img)];
      if (!tag) return;
      e.preventDefault();
      el.dispatchEvent(new CustomEvent('image-menu', { bubbles: true, detail: view.posAtDOM(el) + tag.index }));
    });
    this.fill(el, view);
    return el;
  }

  // Keeps the diagram on screen while its source is edited.
  updateDOM(el: HTMLElement, view: EditorView) {
    if (!el.classList.contains(`cm-block-${this.kind}`)) return false;
    this.fill(el, view);
    return true;
  }

  destroy(el: HTMLElement) {
    clearTimeout(jobs.get(el)?.timer);
    jobs.delete(el);
  }

  fill(el: HTMLElement, view: EditorView) {
    const { src } = this, measure = () => view.requestMeasure({ read: () => { heights.set(src, el.offsetHeight); } });
    sources.set(el, src);
    if (this.kind === 'html') {
      const render = (md: NonNullable<typeof markdownRenderer>) => {
        el.replaceChildren(md.renderBlock(src));
        measure();
      };
      if (markdownRenderer) return render(markdownRenderer);
      const job = {};
      jobs.set(el, job);
      el.textContent = src;
      void loadMarkdown().then((md) => {
        if (el.isConnected && jobs.get(el) === job) render(md);
      }).catch(console.error);
      return;
    }
    if (this.kind === 'math') return renderMath(el, src, true, measure);
    if (this.kind === 'toc') return fillToc(el, view);
    const dark = isDark(), hit = cachedMermaid(src, dark), job: { timer?: number } = {};
    clearTimeout(jobs.get(el)?.timer);
    jobs.set(el, job);
    const show = (svg: string, error = '') => {
      if (jobs.get(el) !== job) return;
      if (svg && shownDiagrams.get(el) !== svg) {
        el.innerHTML = svg;
        shownDiagrams.set(el, svg);
      }
      el.style.minHeight = '';
      el.querySelector('.cm-block-error')?.remove();
      if (error) el.append(Object.assign(document.createElement('pre'), { className: 'cm-block-error', textContent: error }));
      measure();
    };
    if (hit) return show(hit);
    if (!src.trim()) return show('', t.emptyMermaid());
    if (!el.firstChild) el.style.minHeight = `${heights.get(src) ?? 120}px`;
    job.timer = setTimeout(() => {
      if (jobs.get(el) !== job || !el.isConnected) return;
      void renderMermaid(src, dark).then((svg) => show(svg), (err) => show('', String(err?.message ?? err)));
    }, el.firstChild ? 200 : 0);
  }
}

const tables = new WeakMap<HTMLElement, { src: string; table: Table; epoch: number }>();
const parsedTables = new Map<string, Table>();
function editableTable(src: string): Table {
  if (src.length > 32_768) return parseTable(src);
  let parsed = parsedTables.get(src);
  if (!parsed) {
    parsed = parseTable(src);
    if (parsedTables.size === 8) parsedTables.delete(parsedTables.keys().next().value!);
    parsedTables.set(src, parsed);
  }
  return { align: parsed.align.slice(), rows: parsed.rows.map((row) => row.slice()) };
}

// Text with no Markdown, HTML, entity or link punctuation can go straight into the cell.
const plainCell = /^[\p{L}\p{N} -]*$/u;
function paintTableCell(cell: HTMLElement, text: string, md = markdownRenderer) {
  const plain = plainCell.test(text);
  if (md && !plain) cell.replaceChildren(md.renderInline(text.replaceAll('\\|', '|')));
  else cell.textContent = text;
  return !plain && !md;
}

const cellOf = (node: EventTarget | null) => (node as Element | null)?.closest?.<HTMLElement>('th, td') ?? null;
const at = (cell: HTMLElement) => [Number(cell.dataset.r), Number(cell.dataset.c)] as const;

/** Puts the keyboard into a table: its first row coming from above, its last from below. */
export function focusTable(el: HTMLElement, last = false) {
  const cells = el.querySelectorAll<HTMLElement>(last ? 'tr:last-child > *' : 'th');
  cells[0]?.focus();
}

/**
 * A table edited in place. A cell shows its Markdown rendered, and its
 * source while it has the keyboard; every change is written back to the
 * document as the table's Markdown.
 */
class TableWidget extends WidgetType {
  readonly kind = 'table';
  constructor(readonly src: string, readonly epoch: number) { super(); }
  eq(o: TableWidget) { return o.src === this.src && o.epoch === this.epoch; }
  get estimatedHeight() { return heights.get(this.src) ?? -1; }

  toDOM(view: EditorView) {
    const el = document.createElement('div');
    el.className = 'cm-block cm-block-table';
    const range = () => { const from = view.posAtDOM(el); return [from, from + tables.get(el)!.src.length]; };
    // Offsets are in CodeMirror's text, with one character per line break.
    const replace = (from: number, old: string, next: string) => {
      if (old === next) return;
      let a = 0, b = 0;
      while (a < old.length && a < next.length && old[a] === next[a]) a++;
      while (b < old.length - a && b < next.length - a && old[old.length - 1 - b] === next[next.length - 1 - b]) b++;
      const insert = next.slice(a, next.length - b);
      view.dispatch({ changes: { from: from + a, to: from + old.length - b, insert: insert.includes('\n') ? Text.of(insert.split('\n')) : insert }, userEvent: 'input.type' });
    };
    const commit = (row: number, col: number) => {
      const st = tables.get(el)!, [from] = range(), doc = view.state.doc;
      const line = doc.line(doc.lineAt(from).number + row + Number(row > 0));
      const next = editCell(line.text, col, st.table.rows[row][col]), offset = line.from - from;
      st.src = st.src.slice(0, offset) + next + st.src.slice(offset + line.length);
      replace(line.from, line.text, next);
    };
    const focus = (r: number, c: number) => el.querySelector<HTMLElement>(`[data-r="${r}"][data-c="${c}"]`)?.focus();
    // Leaves the table for the line above or below it, which is made if the document ends there.
    const leave = (down: boolean) => {
      const [from, to] = range(), edge = down ? to === view.state.doc.length : from === 0;
      view.dispatch({
        changes: edge ? { from: down ? to : 0, insert: view.state.lineBreak } : undefined,
        selection: { anchor: down ? to + 1 : Math.max(0, from - 1) },
        scrollIntoView: true,
      });
      view.focus();
    };
    const restructure = (action: string, keepColumn = false) => {
      const { table, src } = tables.get(el)!, cell = cellOf(document.activeElement);
      const [r, c] = cell && el.contains(cell) ? at(cell) : [table.rows.length - 1, table.align.length - 1];
      let next: string, nr = r, nc = c;
      if (action === 'addRow' || action === 'removeRow') {
        const lines = src.split('\n');
        if (action === 'addRow') {
          lines.splice(r + 2, 0, formatTableRow(table.align.map(() => '')));
          nr++;
          if (!keepColumn) nc = 0;
        } else {
          if (!r || table.rows.length <= 2) return;
          lines.splice(r + 1, 1);
          nr = Math.min(r, table.rows.length - 2);
        }
        next = lines.join('\n');
      } else {
        const add = action === 'addColumn';
        if (!add && table.align.length <= 1) return;
        next = editColumn(src, c, add);
        nc = add ? c + 1 : Math.min(c, table.align.length - 2);
      }
      const [from] = range();
      replace(from, src, next);
      focus(nr, nc);
    };

    el.addEventListener('mousedown', (e) => {
      const tool = (e.target as Element).closest<HTMLElement>('.cm-table-tools span');
      if (!tool || tool.parentElement !== el.firstElementChild) return;
      e.preventDefault();
      if (tool.dataset.action !== 'tableSource') return restructure(tool.dataset.action!);
      view.dispatch({ selection: { anchor: range()[0] } });
      view.focus();
    });
    el.addEventListener('focusin', (e) => {
      const cell = cellOf(e.target);
      if (!cell) return;
      const [r, c] = at(cell);
      cell.textContent = tables.get(el)!.table.rows[r][c];
      getSelection()?.selectAllChildren(cell);
      getSelection()?.collapseToEnd();
    });
    el.addEventListener('focusout', (e) => {
      const cell = cellOf(e.target);
      if (!cell?.isConnected) return;
      const [r, c] = at(cell);
      const { table } = tables.get(el)!;
      const text = table.rows[r]?.[c] ?? '';
      if (paintTableCell(cell, text)) void loadMarkdown().then((md) => {
        if (!cell.isConnected || cell === document.activeElement || tables.get(el)?.table !== table || table.rows[r]?.[c] !== text) return;
        paintTableCell(cell, text, md);
        view.requestMeasure();
      }).catch(console.error);
      view.requestMeasure();
    });
    el.addEventListener('input', (e) => {
      const cell = cellOf(e.target);
      if (!cell) return;
      const [r, c] = at(cell);
      const rows = tables.get(el)!.table.rows, next = cellSource(cell.textContent ?? '');
      if (rows[r][c] === next) return;
      rows[r][c] = next;
      commit(r, c);
    });
    el.addEventListener('keydown', (e) => {
      const cell = cellOf(e.target);
      if (!cell || e.isComposing) return;
      const [r, c] = at(cell), { table } = tables.get(el)!, rows = table.rows.length, cols = table.align.length;
      const handled = () => { e.preventDefault(); e.stopPropagation(); };
      if (e.key === 'Tab') {
        handled();
        const i = r * cols + c + (e.shiftKey ? -1 : 1);
        if (i < 0) return leave(false);
        if (i >= rows * cols) return restructure('addRow');
        focus(Math.floor(i / cols), i % cols);
      } else if (e.key === 'Enter' || e.key === 'ArrowDown') {
        handled();
        if (r + 1 < rows) focus(r + 1, c);
        else if (e.key === 'Enter') restructure('addRow', true);
        else leave(true);
      } else if (e.key === 'ArrowUp') {
        handled();
        if (r) focus(r - 1, c); else leave(false);
      } else if (e.key === 'Escape') {
        handled();
        view.dispatch({ selection: { anchor: range()[0] } });
        view.focus();
      } else if (e.key.toLowerCase() === 'z' && (e.metaKey || e.ctrlKey)) {
        handled();
        (e.shiftKey ? redo : undo)(view);
      }
    });
    this.render(el, view, this.src);
    return el;
  }

  // What the user types comes back here as the document's new source: the cells already show it.
  updateDOM(el: HTMLElement, view: EditorView) {
    const st = tables.get(el);
    if (!st) return false;
    if (st.src === this.src && st.epoch === this.epoch) return true;
    const cell = cellOf(document.activeElement), where = cell && el.contains(cell) ? at(cell) : null;
    this.render(el, view, this.src);
    if (where) el.querySelector<HTMLElement>(`[data-r="${where[0]}"][data-c="${where[1]}"]`)?.focus();
    return true;
  }

  render(el: HTMLElement, view: EditorView, src: string) {
    const table = editableTable(src), dom = document.createElement('table'), tools = document.createElement('div');
    const pending: HTMLTableCellElement[] = [];
    tables.set(el, { src, table, epoch: this.epoch });
    table.rows.forEach((row, r) => {
      const tr = dom.insertRow();
      row.forEach((text, c) => {
        const cell = document.createElement(r ? 'td' : 'th');
        cell.contentEditable = 'plaintext-only';
        cell.dataset.r = String(r);
        cell.dataset.c = String(c);
        cell.style.textAlign = table.align[c];
        if (paintTableCell(cell, text)) pending.push(cell);
        tr.append(cell);
      });
    });
    tools.className = 'cm-table-tools';
    tools.append(...(['addRow', 'removeRow', 'addColumn', 'removeColumn', 'tableSource'] as const).map((action) => {
      const button = document.createElement('span');
      button.dataset.action = action;
      button.textContent = t[action]();
      return button;
    }));
    el.replaceChildren(tools, dom);
    const measure = () => view.requestMeasure({ read: () => { heights.set(src, el.offsetHeight); } });
    measure();
    if (pending.length) void loadMarkdown().then((md) => {
      if (!el.isConnected || tables.get(el)?.table !== table) return;
      for (const cell of pending) {
        if (cell === document.activeElement) continue;
        const [r, c] = at(cell);
        paintTableCell(cell, table.rows[r][c], md);
      }
      measure();
    }).catch(console.error);
  }
}

// HTML that shows nothing, such as a comment or an anchor, stays as source: there would be nothing to click.
const showsSomething = (html: string) => /<(img|svg|hr|video|audio|table|details|picture)\b/i.test(html) || !!html.replace(/<!--[\s\S]*?-->|<[^>]*>/g, '').trim();

// An HTML block ends at a blank line, though what it opened may close blocks later: <details>, a blank line, Markdown, </details>.
const containers = /<(\/?)(details|div|table|section|article|aside|center|figure|blockquote|ul|ol|dl|p)\b[^>]*>/gi;
const piece = 50;
function unclosed(state: EditorState, n: SyntaxNode) {
  let depth = 0;
  for (const m of state.sliceDoc(n.from, n.to).matchAll(containers)) depth += m[1] ? -1 : m[0].endsWith('/>') ? 0 : 1;
  return depth;
}
/** The block that closes what an HTML block opens, at most `piece` blocks on; the block itself if none does. */
function htmlEnd(state: EditorState, open: SyntaxNode): SyntaxNode {
  let depth = unclosed(state, open);
  if (depth <= 0) return open;
  for (let n = open.nextSibling, i = 0; n && i < piece; n = n.nextSibling, i++)
    if (n.name === 'HTMLBlock' && (depth += unclosed(state, n)) <= 0) return n;
  return open;
}
/**
 * Where to redo blocks from so that the piece a block is or was part of
 * is redone whole: the earliest HTML block near before it that leaves
 * something open. Whether that one closes, and where, is what an edit
 * further down can have changed.
 */
function pieceStart(state: EditorState, node: SyntaxNode): SyntaxNode {
  let start = node;
  for (let n = node.prevSibling, i = 0; n && i < piece; n = n.prevSibling, i++)
    if (n.name === 'HTMLBlock' && unclosed(state, n) > 0) start = n;
  return start;
}

// The extent of previewable blocks and HTML made of several blocks. A preview can be
// hidden by the selection while still needing to update when the selection moves.
class Piece extends RangeValue {}
const pieceMark = new Piece();
interface Blocks { decos: DecorationSet; pieces: RangeSet<Piece> }
const none: Blocks = { decos: Decoration.none, pieces: RangeSet.empty };

/**
 * Replaces what the field holds for the top-level blocks touching
 * from..to with what those blocks are now, and leaves the rest alone.
 * The range grows to take in whole whatever reaches into it: what a
 * decoration or a piece spanned before, and the pieces found now.
 */
function patch(value: Blocks, state: EditorState, from: number, to: number): Blocks {
  const add: Range<Decoration>[] = [], pieces: Range<Piece>[] = [], sel = state.selection.main, { doc } = state;
  const top = syntaxTree(state).topNode;
  const reach = () => {
    const was = to;
    for (const set of [value.decos, value.pieces]) set.between(from, to, (f, t) => { from = Math.min(from, f); to = Math.max(to, t); });
    return to > was;
  };
  reach();
  // HTML an earlier block opened is redone from that block, or from the start of the piece that block is in.
  let n = top.childAfter(from - 1);
  if (n) {
    from = Math.min(from, pieceStart(state, n).from);
    value.pieces.between(from, from, (f) => { from = Math.min(from, f); });
    n = top.childAfter(from - 1);
  }
  do {
    for (; n && n.from <= to; n = n.nextSibling) {
      const first = n, line = doc.lineAt(n.from), start = line.from;
      let widget: WidgetType | undefined, below = false;
      if (n.name === 'FencedCode') {
        const info = n.getChild('CodeInfo'), code = n.getChild('CodeText');
        if (info && state.sliceDoc(info.from, info.to).trim().toLowerCase() === 'mermaid')
          widget = new BlockWidget('mermaid', code ? state.sliceDoc(code.from, code.to) : '', epoch), below = true;
      } else if (n.name === 'BlockMath') {
        widget = new BlockWidget('math', texOf(state.sliceDoc(n.from, n.to)), epoch), below = true;
      } else if (n.name === 'Table') {
        widget = new TableWidget(doc.sliceString(start, doc.lineAt(n.to).to), epoch);
      } else if (n.name === 'Paragraph') {
        if (n.to <= line.to && line.text[n.from - start] === '[' && line.text.trim().toLowerCase() === '[toc]')
          widget = new BlockWidget('toc', '', epoch);
      } else if (n.name === 'HTMLBlock') {
        n = htmlEnd(state, n);
        const src = doc.sliceString(start, n.to);
        if (showsSomething(src)) widget = new BlockWidget('html', src, epoch);
      }
      const end = doc.lineAt(n.to).to;
      to = Math.max(to, end);
      if (widget || n !== first) pieces.push(pieceMark.range(start, end));
      if (!widget) continue;
      // A diagram or math being edited shows below its source; a table or HTML gives way to its source.
      if (sel.from > n.to || sel.to < first.from) add.push(Decoration.replace({ widget, block: true }).range(start, end));
      else if (below) add.push(Decoration.widget({ widget, block: true, side: 1 }).range(end));
    }
  } while (reach());
  if (!pieces.length && !value.pieces.size) return none;
  const lo = doc.lineAt(from).from, hi = doc.lineAt(Math.min(to, doc.length)).to;
  const filter = (start: number) => start < lo || start > hi;
  return {
    decos: value.decos.update({ add, filterFrom: lo, filterTo: hi, filter }),
    pieces: value.pieces.update({ add: pieces, filterFrom: lo, filterTo: hi, filter }),
  };
}

export const build = (state: EditorState) => patch(none, state, 0, state.doc.length);

function patchSelection(value: Blocks, state: EditorState, from: number, to: number): Blocks {
  let first = state.doc.length, last = -1;
  value.pieces.between(from, to, (a, b) => { first = Math.min(first, a); last = Math.max(last, b); });
  return last < 0 ? value : patch(value, state, first, last);
}

/**
 * Follows a transaction by redoing only the blocks it can have changed, so
 * that typing costs the same in a document of any length. Blocks parse one
 * after another and top-level blocks carry no state over, so a change
 * reaches back to the block before it, and forward until a block starts
 * where one started before. While a long document is still being parsed
 * its tree ends in a block cut short: what lies from that block on is
 * redone whenever the tree's end moves.
 */
function update(value: Blocks, tr: Transaction): Blocks {
  const { state, startState, changes } = tr, tree = syntaxTree(state), old = syntaxTree(startState), top = tree.topNode;
  if (isRefresh(tr.effects)) return build(state);
  const was = startState.selection.main, now = state.selection.main;
  const tail = (v: Blocks) =>
    patch(v, state, Math.min(top.lastChild?.from ?? 0, changes.mapPos(old.topNode.lastChild?.from ?? 0)), state.doc.length);
  if (!tr.docChanged) {
    if (tree !== old) value = tail(value);
    if (!tr.selection || !value.pieces.size || (was.from === now.from && was.to === now.to)) return value;
    if (was.empty && now.empty) {
      const left = Math.min(was.head, now.head), right = Math.max(was.head, now.head);
      const block = top.childAfter(left - 1);
      // A block or an HTML piece covers both positions if they lie inside one top-level node.
      if (block && block.from <= left && right <= block.to) return value;
    }
    if (was.empty || now.empty || was.to < now.from || now.to < was.from)
      return patchSelection(patchSelection(value, state, was.from, was.to), state, now.from, now.to);
    // Blocks wholly inside the overlap already have the right preview state.
    if (was.from !== now.from) value = patchSelection(value, state, Math.min(was.from, now.from), Math.max(was.from, now.from));
    if (was.to !== now.to) value = patchSelection(value, state, Math.min(was.to, now.to), Math.max(was.to, now.to));
    return value;
  }
  let from = Math.min(now.from, changes.mapPos(was.from, -1)), to = Math.max(now.to, changes.mapPos(was.to, 1));
  changes.iterChangedRanges((_a, _b, f, t) => { from = Math.min(from, f); to = Math.max(to, t); });
  const before = top.childBefore(from);
  from = (before?.prevSibling ?? before)?.from ?? 0;
  const back = changes.invertedDesc;
  let next = top.childAfter(to);
  while (next && (next.from <= to || old.topNode.childAfter(back.mapPos(next.from) - 1)?.from !== back.mapPos(next.from))) next = next.nextSibling;
  value = patch({ decos: value.decos.map(changes), pieces: value.pieces.map(changes) }, state, from, next ? next.from - 1 : state.doc.length);
  return next && tree.length !== changes.mapPos(old.length) ? tail(value) : value;
}

/** Top-level diagrams, math, tables and HTML, rendered in place. */
export const blocks = StateField.define<Blocks>({
  create: build,
  update,
  provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
});
