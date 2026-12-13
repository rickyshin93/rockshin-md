import { syntaxTree } from '@codemirror/language';
import type { Range } from '@codemirror/state';
import { Decoration, type EditorView, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { epoch, isRefresh } from './blocks';
import { renderMath } from './render';
import { texOf } from './syntax';
import { imgAttrs, markdownValue, resolveSrc } from './util';

const sizes = new Map<string, [number, number]>();

class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly epoch: number, readonly offset: number, readonly width = '') { super(); }
  eq(o: ImageWidget) { return o.src === this.src && o.alt === this.alt && o.epoch === this.epoch && o.width === this.width && o.offset === this.offset; }
  toDOM(view: EditorView) {
    const img = document.createElement('img'), url = resolveSrc(this.src), size = sizes.get(url);
    img.className = 'cm-img';
    img.alt = img.title = this.alt;
    if (this.width) img.style.width = /^\d+$/.test(this.width) ? `${this.width}px` : this.width;
    else if (size) [img.width, img.height] = size;
    img.onload = () => { sizes.set(url, [img.naturalWidth, img.naturalHeight]); view.requestMeasure(); };
    img.onerror = () => { img.classList.add('cm-img-broken'); view.requestMeasure(); };
    const start = () => view.posAtDOM(img) - this.offset;
    img.onmousedown = (e) => { if (e.button) return; e.preventDefault(); view.dispatch({ selection: { anchor: start() } }); view.focus(); };
    // The menu of an image is the window's to show: it knows the document and can reach Go.
    img.oncontextmenu = (e) => { e.preventDefault(); img.dispatchEvent(new CustomEvent('image-menu', { bubbles: true, detail: start() })); };
    img.src = url;
    return img;
  }
}

class TextWidget extends WidgetType {
  constructor(readonly cls: string, readonly text: string) { super(); }
  eq(o: TextWidget) { return o.cls === this.cls && o.text === this.text; }
  toDOM() { return Object.assign(document.createElement('span'), { className: this.cls, textContent: this.text }); }
  ignoreEvent() { return false; }
}

class MathWidget extends WidgetType {
  constructor(readonly tex: string) { super(); }
  eq(o: MathWidget) { return o.tex === this.tex; }
  toDOM(view: EditorView) {
    const el = Object.assign(document.createElement('span'), { className: 'cm-math' });
    renderMath(el, this.tex, false, () => view.requestMeasure());
    return el;
  }
  ignoreEvent() { return false; }
}

class Checkbox extends WidgetType {
  constructor(readonly checked: boolean) { super(); }
  eq(o: Checkbox) { return o.checked === this.checked; }
  toDOM(view: EditorView) {
    const box = document.createElement('span');
    box.className = this.checked ? 'cm-task cm-task-done' : 'cm-task';
    box.onmousedown = (e) => {
      e.preventDefault();
      const pos = view.posAtDOM(box);
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: this.checked ? ' ' : 'x' } });
    };
    return box;
  }
}

const hide = Decoration.replace({});
const marks: Record<string, Decoration> = Object.fromEntries(Object.entries({
  Emphasis: 'cm-em', StrongEmphasis: 'cm-strong', Strikethrough: 'cm-strike', InlineCode: 'cm-code',
}).map(([name, cls]) => [name, Decoration.mark({ class: cls })]));
const source = Decoration.mark({ class: 'cm-math-src' }), footnote = Decoration.mark({ class: 'cm-fn-src' });
const link = Decoration.mark({ class: 'cm-link' }), indent = Decoration.mark({ class: 'cm-indent' });
const listNumber = Decoration.mark({ class: 'cm-list-number' });
const bullet = Decoration.replace({ widget: new TextWidget('cm-bullet', '') });
const noBullet = Decoration.replace({ widget: new TextWidget('cm-no-bullet', ' ') });
const rule = Decoration.replace({ widget: new TextWidget('cm-hr', '') });
const lines = new Map<string, Decoration>();
const line = (cls: string, style = '') => {
  let d = lines.get(cls + style);
  if (!d) lines.set(cls + style, d = Decoration.line({ class: cls || undefined, attributes: style ? { style } : undefined }));
  return d;
};

const measuredPrefix = new WeakSet<EditorView>();
function measureListPrefix(view: EditorView) {
  if (measuredPrefix.has(view)) return;
  measuredPrefix.add(view);
  const probe = Object.assign(document.createElement('span'), { className: 'cm-indent', textContent: '0'.repeat(20) });
  probe.style.cssText = 'position:absolute;visibility:hidden';
  view.dom.append(probe);
  view.requestMeasure({
    read: () => probe.getBoundingClientRect().width / 20,
    write: (width) => {
      view.dom.style.setProperty('--ch', `${width}px`);
      probe.remove();
      view.requestMeasure();
    },
  });
}

function build(view: EditorView) {
  const { state } = view, { doc } = state, sel = state.selection.main;
  const out: Range<Decoration>[] = [];
  // Per line, where its list prefix ends: wrapped text hangs under the item's text.
  const hang = new Map<number, [from: number, to: number]>();
  let caretFrom = 0, caretTo = doc.length;
  const touches = (from: number, to: number) => {
    if (!sel.empty) return sel.from <= to && sel.to >= from;
    // Intersect the caret positions that give the same answer for every visible mark.
    if (sel.head < from) { caretTo = Math.min(caretTo, from - 1); return false; }
    if (sel.head > to) { caretFrom = Math.max(caretFrom, to + 1); return false; }
    caretFrom = Math.max(caretFrom, from);
    caretTo = Math.min(caretTo, to);
    return true;
  };
  const lineTouched = (pos: number) => { const l = doc.lineAt(pos); return touches(l.from, l.to); };
  // A viewport plugin may decorate several lines, but cannot replace a
  // line break. Keep multiline source visible as when it is being edited.
  const showSource = (from: number, to: number) => doc.lineAt(from).to < to || touches(from, to);
  const add = (from: number, to: number, d: Decoration) => { if (from < to) out.push(d.range(from, to)); };
  const hideUnlessIn = (n: { from: number; to: number }, parent: SyntaxNode | null) => { if (parent && !touches(parent.from, parent.to)) add(n.from, n.to, hide); };
  const setHang = (lineFrom: number, from: number, to: number) => { if (to > (hang.get(lineFrom)?.[1] ?? from)) hang.set(lineFrom, [from, to]); };

  for (const range of view.visibleRanges) {
    const eachLine = (from: number, to: number, fn: (l: { from: number; to: number; text: string }) => void) => {
      for (let pos = Math.max(from, range.from), end = Math.min(to, range.to); pos <= end;) {
        const l = doc.lineAt(pos);
        fn(l);
        pos = l.to + 1;
      }
    };
    const quoteLength = (text: string) => /^(?: {0,3}> ?)*/.exec(text)![0].length;
    syntaxTree(state).iterate({ from: range.from, to: range.to, enter(n) {
      const { name, from, to } = n;
      if (marks[name]) return add(from, to, marks[name]);
      const heading = /^(?:ATX|Setext)Heading(\d)/.exec(name);
      if (heading) return void out.push(line(`cm-h cm-h${heading[1]}`).range(doc.lineAt(from).from));
      switch (name) {
        case 'HeaderMark': {
          const parent = n.node.parent!;
          if (!parent.name.startsWith('ATX') || lineTouched(from)) return;
          return add(from, from === parent.from ? Math.min(to + 1, parent.to) : to, hide);
        }
        case 'EmphasisMark': case 'StrikethroughMark':
          return hideUnlessIn(n, n.node.parent);
        case 'CodeMark':
          return n.node.parent!.name === 'InlineCode' ? hideUnlessIn(n, n.node.parent) : undefined;
        case 'InlineMath':
          return showSource(from, to) ? add(from, to, source) : add(from, to, Decoration.replace({ widget: new MathWidget(texOf(doc.sliceString(from, to))) }));
        case 'BlockMath':
          if (n.node.parent!.name !== 'Document' || touches(from, to)) eachLine(from, to, (l) => out.push(line('cm-src').range(l.from)));
          return false;
        case 'Footnote':
          // A reference shows as a superscript; a definition's label as it is.
          if (touches(from, to) || doc.sliceString(to, to + 1) === ':') return add(from, to, footnote);
          return add(from, to, Decoration.replace({ widget: new TextWidget('cm-fn', doc.sliceString(from + 2, to - 1)) }));
        case 'LinkReference':
          if (doc.sliceString(from, from + 2) !== '[^') return;
          add(from, from + doc.sliceString(from, to).indexOf(']') + 1, footnote);
          return false;
        case 'Link': {
          const m = n.node.getChildren('LinkMark');
          if (m.length < 2) return;
          add(m[0].to, m[1].from, link);
          if (n.node.getChild('URL') && doc.lineAt(m[1].from).to >= to && !touches(from, to)) { add(m[0].from, m[0].to, hide); add(m[1].from, to, hide); }
          return;
        }
        case 'URL':
          return n.node.parent!.name === 'Link' || n.node.parent!.name === 'Image' ? undefined : add(from, to, link);
        case 'Image': {
          const url = n.node.getChild('URL'), m = n.node.getChildren('LinkMark');
          if (!url || m.length < 2) return false;
          const editing = showSource(from, to);
          const widget = new ImageWidget(markdownValue(doc.sliceString(url.from, url.to).replace(/^<|>$/g, '')), markdownValue(doc.sliceString(m[0].to, m[1].from)), epoch, editing ? to - from : 0);
          out.push(editing ? Decoration.widget({ widget, side: 1 }).range(to) : Decoration.replace({ widget }).range(from, to));
          return false;
        }
        case 'HTMLTag': {
          // An image written as HTML, as one resized is.
          const tag = doc.sliceString(from, to);
          if (!/^<img\b/i.test(tag)) return;
          const editing = showSource(from, to);
          const { src, alt, width } = imgAttrs(tag), widget = new ImageWidget(src, alt, epoch, editing ? to - from : 0, width);
          out.push(editing ? Decoration.widget({ widget, side: 1 }).range(to) : Decoration.replace({ widget }).range(from, to));
          return;
        }
        case 'Blockquote':
          return eachLine(from, to, (l) => out.push(line('cm-quote').range(l.from)));
        case 'QuoteMark':
          return lineTouched(from) ? undefined : add(from, doc.sliceString(to, to + 1) === ' ' ? to + 1 : to, hide);
        case 'ListItem':
          return eachLine(from, to, (l) => {
            if (l.from <= from) return;
            const start = l.from + quoteLength(l.text);
            setHang(l.from, start, start + /^[ \t]*/.exec(doc.sliceString(start, l.to))![0].length);
          });
        case 'ListMark': {
          const l = doc.lineAt(from);
          setHang(l.from, l.from + quoteLength(l.text), Math.min(to + 1, l.to));
          if (!/[-*+]/.test(doc.sliceString(from, to))) return add(from, to, listNumber);
          if (!touches(from, to)) add(from, to, n.node.parent?.getChild('Task') ? noBullet : bullet);
          return;
        }
        case 'TaskMarker':
          return touches(from, to) ? undefined : add(from, to, Decoration.replace({ widget: new Checkbox(doc.sliceString(from + 1, from + 2) !== ' ') }));
        case 'HorizontalRule':
          return lineTouched(from) ? undefined : add(from, to, rule);
        case 'FencedCode': {
          const info = n.node.getChild('CodeInfo'), lang = info ? doc.sliceString(info.from, info.to).trim() : '';
          const active = touches(from, to), first = doc.lineAt(from), last = doc.lineAt(to);
          if (!active && lang.toLowerCase() === 'mermaid' && n.node.parent!.name === 'Document') return false;
          const close = n.node.getChildren('CodeMark').findLast((m) => m.from > first.to);
          eachLine(from, to, (l) => {
            const open = l.from === first.from, fence = open || (!!close && l.from === last.from);
            out.push(line(`cm-cb${open ? ' cm-cb-open' : ''}${l.from === last.from ? ' cm-cb-close' : ''}${fence ? ' cm-fence' : ''}`).range(l.from));
            if (!fence || active) return;
            if (open) out.push(Decoration.replace({ widget: new TextWidget('cm-lang', lang.split(/\s/)[0]) }).range(from, first.to));
            else add(close!.from, close!.to, hide);
          });
          return false;
        }
        case 'CodeBlock':
          eachLine(from, to, (l) => out.push(line('cm-cb').range(l.from)));
          return false;
        case 'Table': case 'HTMLBlock': case 'CommentBlock':
          eachLine(from, to, (l) => out.push(line('cm-src').range(l.from)));
          return false;
      }
    } });
  }
  for (const [lineFrom, [from, to]] of hang) {
    add(from, to, indent);
    out.push(line('', `--hang:${to - from}`).range(lineFrom));
  }
  if (hang.size) measureListPrefix(view);
  return { decorations: Decoration.set(out, true), caretFrom, caretTo };
}

/** Styles Markdown in place and hides its marks away from the cursor, for the lines on screen only. */
export const preview = ViewPlugin.fromClass(class {
  private current: ReturnType<typeof build>;
  constructor(view: EditorView) { this.current = build(view); }
  get decorations() { return this.current.decorations; }
  update(u: ViewUpdate) {
    const { main } = u.state.selection;
    const selectionChanged = u.selectionSet && (!u.startState.selection.main.empty || !main.empty ||
      main.head < this.current.caretFrom || main.head > this.current.caretTo);
    if (u.docChanged || u.viewportChanged || selectionChanged || syntaxTree(u.startState) !== syntaxTree(u.state) || u.transactions.some((tr) => isRefresh(tr.effects)))
      this.current = build(u.view);
  }
}, { decorations: (v) => v.decorations });
