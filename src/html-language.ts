import { defineLanguageFacet, forceParsing, Language, LanguageSupport, ParseContext } from '@codemirror/language';
import { Compartment } from '@codemirror/state';
import { ViewPlugin, type EditorView } from '@codemirror/view';
import { Parser, type Input, type TreeFragment } from '@lezer/common';

/** Keeps HTML and its embedded CSS and JavaScript parsers off the Markdown startup path. */
export function deferMarkdownHTML(importHTML: () => Promise<{ html(config: { matchClosingTags: false }): LanguageSupport }>) {
  let support: LanguageSupport | undefined;
  let loading: Promise<LanguageSupport> | undefined;
  const load = () => loading ??= importHTML().then(({ html }) => support = html({ matchClosingTags: false }));
  let skipped: Parser | undefined;
  const parser = new class extends Parser {
    createParse(input: Input, fragments: readonly TreeFragment[], ranges: readonly { from: number; to: number }[]) {
      const nested = support?.language.parser ?? (skipped ??= ParseContext.getSkippingParser(load()));
      return nested.createParse(input, fragments, ranges);
    }
  }();

  const extensions = new Compartment();
  const pending = [] as const;
  const attach = ViewPlugin.fromClass(class {
    waiting = false;
    constructor(readonly view: EditorView) { this.update(); }
    update() {
      if (this.waiting || !loading || extensions.get(this.view.state) !== pending) return;
      this.waiting = true;
      void loading.then((ready) => {
        if (this.view.plugin(attach) !== this) return;
        this.view.dispatch({ effects: extensions.reconfigure(ready.support) });
        forceParsing(this.view, this.view.viewport.to, 12);
      }, console.error);
    }
  });
  return { placeholder: new LanguageSupport(new Language(defineLanguageFacet(), parser), [extensions.of(pending), attach]), load };
}
