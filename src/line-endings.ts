import { invertedEffects, isolateHistory } from '@codemirror/commands';
import { Compartment, EditorState, MapMode, RangeSet, RangeSetBuilder, RangeValue, StateEffect, StateField, Text } from '@codemirror/state';
import { changedText } from './util';

// CodeMirror counts each newline as one position. Keep only the separators
// which differ from the first one, mapped along with the text they belong to.
class LineBreak extends RangeValue {
  startSide = 1;
  endSide = 1;
  mapMode = MapMode.TrackAfter;
  constructor(readonly text: string) { super(); }
}
const ending = new Compartment();
const restore = StateEffect.define<RangeSet<LineBreak>>();
const exceptions = StateField.define<RangeSet<LineBreak>>({
  create: () => RangeSet.empty,
  update(previous, tr) {
    // A grouped undo carries the snapshots in reverse edit order.
    for (let i = tr.effects.length - 1; i >= 0; i--) {
      const effect = tr.effects[i];
      if (effect.is(restore)) return effect.value;
    }
    return previous.size ? previous.map(tr.changes) : previous;
  },
});
const remember = invertedEffects.of(tr => {
  if (!tr.docChanged) return [];
  const previous = tr.startState.field(exceptions);
  if (tr.effects.some(e => e.is(restore)))
    return [restore.of(previous), ending.reconfigure(ending.get(tr.startState)!)];
  return previous.size ? [restore.of(previous)] : [];
});

function parse(text: string) {
  const sep = /\r\n?|\n/.exec(text)?.[0] ?? '\n';
  const config = sep === '\n' ? [] : EditorState.lineSeparator.of(sep);
  const mixed = sep === '\n' ? text.includes('\r') : sep === '\r' ? text.includes('\n') : /\r(?!\n)|(?<!\r)\n/.test(text);
  if (!mixed) return { doc: Text.of(text.split(sep)), config, breaks: RangeSet.empty };
  const builder = new RangeSetBuilder<LineBreak>();
  let extra = 0;
  for (const match of text.matchAll(/\r\n?|\n/g)) {
    const pos = match.index! - extra;
    if (match[0] !== sep) builder.add(pos, pos, new LineBreak(match[0]));
    extra += match[0].length - 1;
  }
  return { doc: Text.of(text.split(/\r\n?|\n/)), config, breaks: builder.finish() };
}

export function documentConfig(text: string) {
  const { doc, config, breaks } = parse(text);
  return { doc, extensions: [ending.of(config), exceptions.init(() => breaks), remember] };
}

export function sourceText(state: EditorState) {
  const breaks = state.field(exceptions);
  if (!breaks.size) return state.sliceDoc();
  const cursor = breaks.iter();
  let lastCR = -2;
  return state.doc.toString().replace(/\n/g, (_, pos) => {
    let sep = state.lineBreak;
    if (cursor.value && cursor.from === pos) {
      sep = cursor.value.text;
      cursor.next();
    }
    // Deleting the text between CR and LF must leave two line breaks.
    if (sep === '\r') lastCR = pos;
    if (sep === '\n' && pos === lastCR + 1) return '\r\n';
    return sep;
  });
}

export function diskUpdate(state: EditorState, text: string) {
  const { doc, config, breaks } = parse(text);
  return state.update({
    changes: changedText(state.doc, doc),
    effects: [ending.reconfigure(config), restore.of(breaks)],
    annotations: isolateHistory.of('full'),
  });
}
