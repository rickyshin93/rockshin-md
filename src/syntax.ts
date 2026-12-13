import type { MarkdownConfig } from '@lezer/markdown';
import type MarkdownIt from 'markdown-it';

/**
 * Returns where the math that opens at text[start], a `$` or `$$`, ends,
 * or -1. As in pandoc, `$` opens before a non-space and closes after one
 * and not before a digit, so that "$5 and $10" is not math.
 */
export function mathEnd(text: string, start: number, max = text.length): number {
  const n = text[start + 1] === '$' ? 2 : 1, open = start + n;
  if (open >= max || /\s/.test(text[open])) return -1;
  for (let i = open; i < max; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '$' && (n === 1 || text[i + 1] === '$')) {
      if (i === open) return -1;
      if (!/\s/.test(text[i - 1]) && !(n === 1 && /\d/.test(text[i + 1] ?? ''))) return i + n;
    }
  }
  return -1;
}

/** Strips the `$`s of math source. */
export function texOf(src: string) {
  const text = src.trim();
  if (text.startsWith('$$')) return text.slice(2).replace(/\$\$$/, '').trim();
  return text.replace(/^\$|\$$/g, '').trim();
}

export function closedMathLine(line: string) {
  const trimmed = line.trimEnd();
  return trimmed.length >= 4 && trimmed.endsWith('$$');
}

/** Recognize markers before Markdown removes escapes and list spacing. */
export function documentMarkers(md: InstanceType<typeof MarkdownIt>) {
  md.core.ruler.before('inline', 'document_markers', ({ tokens }) => {
    for (let i = 1; i < tokens.length; i++) {
      const token = tokens[i], paragraph = tokens[i - 1];
      if (token.type !== 'inline' || paragraph.type !== 'paragraph_open') continue;
      if (!paragraph.level && token.content.toLowerCase() === '[toc]') paragraph.attrSet('class', 'toc-marker');
      const item = tokens[i - 2];
      if (item?.type !== 'list_item_open') continue;
      const task = /^\[([ xX])\]\s/.exec(token.content);
      if (!task) continue;
      item.attrSet('class', 'task');
      const box = task[1] === ' ' ? 'box' : 'box checked';
      token.content = `<span class="${box}"></span>` + token.content.slice(task[0].length);
    }
  });
}

/**
 * What the editor's syntax tree knows beyond GFM: `$inline$` and
 * `$$block$$` math, a block running to its closing `$$` or the end, and
 * `[^footnote]` labels, which would else read as superscript.
 */
export const extraSyntax: MarkdownConfig = {
  defineNodes: [{ name: 'InlineMath' }, { name: 'BlockMath', block: true }, { name: 'Footnote' }],
  parseInline: [{
    name: 'Footnote',
    before: 'Link',
    parse(cx, next, pos) {
      const m = next === 91 ? /^\[\^[^\s\[\]]+\]/.exec(cx.text.slice(pos - cx.offset, pos - cx.offset + 80)) : null;
      return m ? cx.addElement(cx.elt('Footnote', pos, pos + m[0].length)) : -1;
    },
  }, {
    name: 'InlineMath',
    before: 'Escape',
    parse(cx, next, pos) {
      if (next !== 36) return -1;
      const end = mathEnd(cx.text, pos - cx.offset);
      return end < 0 ? -1 : cx.addElement(cx.elt('InlineMath', pos, end + cx.offset));
    },
  }],
  parseBlock: [{
    name: 'BlockMath',
    before: 'FencedCode',
    parse(cx, line) {
      if (line.text.slice(line.pos, line.pos + 2) !== '$$') return false;
      const from = cx.lineStart + line.pos;
      let closed = closedMathLine(line.text.slice(line.pos));
      while (!closed && cx.nextLine()) closed = line.text.trimEnd().endsWith('$$');
      const to = closed ? cx.lineStart + line.text.length : cx.prevLineEnd();
      if (closed) cx.nextLine();
      cx.addElement(cx.elt('BlockMath', from, to));
      return true;
    },
  }],
};

/** The same math for markdown-it, as elements that render.ts fills in. */
export const mathPlugin = (md: InstanceType<typeof MarkdownIt>) => {
  md.inline.ruler.before('escape', 'math_inline', (state, silent) => {
    if (state.src[state.pos] !== '$') return false;
    const end = mathEnd(state.src, state.pos, state.posMax);
    if (end < 0) return false;
    if (!silent) state.push('math_inline', 'span', 0).content = texOf(state.src.slice(state.pos, end));
    state.pos = end;
    return true;
  });
  md.block.ruler.before('fence', 'math_block', (state, start, end, silent) => {
    const text = (l: number) => state.src.slice(state.bMarks[l] + state.tShift[l], state.eMarks[l]);
    const first = text(start);
    if (!first.startsWith('$$')) return false;
    let last = start, closed = closedMathLine(first);
    while (!closed && last + 1 < end) closed = text(++last).trimEnd().endsWith('$$');
    if (silent) return true;
    const token = state.push('math_block', 'div', 0);
    token.content = texOf(state.getLines(start, last + 1, state.tShift[start], false));
    token.map = [start, last + 1];
    state.line = last + 1;
    return true;
  }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.renderer.rules.math_inline = (tokens, i) => `<span class="math-inline">${md.utils.escapeHtml(tokens[i].content)}</span>`;
  md.renderer.rules.math_block = (tokens, i) => `<div class="math-block">${md.utils.escapeHtml(tokens[i].content)}</div>\n`;
};
