import { Compartment } from '@codemirror/state';
import { type Command, type EditorView, type KeyBinding, ViewPlugin } from '@codemirror/view';

type Search = typeof import('./find-commands');
let search: Search | undefined, loading: Promise<Search> | undefined;
const panel = new Compartment(), unopened = [] as const;
// Each mounted tab has its own instance. A pending command belongs to that tab.
const tab = ViewPlugin.define(() => ({}));
export const findSupport = [tab, panel.of(unopened)];

function searchCommand(method: 'openSearchPanel' | 'findNext' | 'findPrevious' | 'gotoLine' | 'selectSelectionMatches' | 'selectNextOccurrence', opensPanel = false): Command {
  function run(view: EditorView, library: Search) {
    if (opensPanel && panel.get(view.state) === unopened) {
      view.dispatch({ effects: panel.reconfigure(library.findPanel) });
      return library.openSearchPanel(view);
    }
    return library[method](view);
  }
  return (view) => {
    if (search) return run(view, search);
    const origin = view.plugin(tab);
    loading ??= import('./find-commands').then((module) => search = module);
    void loading.then((library) => {
      if (view.plugin(tab) === origin && view.dom.contains(view.root.activeElement)) run(view, library);
    }, console.error);
    return true;
  };
}

export const openFind = searchCommand('openSearchPanel', true);
const next = searchCommand('findNext', true), previous = searchCommand('findPrevious', true);
const selectMatches = searchCommand('selectSelectionMatches');
const scope = 'editor search-panel';

/** CodeMirror's default search bindings, available before the search module is loaded. */
export const findKeymap: readonly KeyBinding[] = [
  { key: 'Mod-f', run: openFind, scope },
  { key: 'F3', run: next, shift: previous, scope, preventDefault: true },
  { key: 'Mod-g', run: next, shift: previous, scope, preventDefault: true },
  { key: 'Escape', run: (view) => search?.closeSearchPanel(view) ?? false, scope },
  { key: 'Mod-Shift-l', run: (view) => view.state.selection.ranges.length === 1 && !view.state.selection.main.empty && selectMatches(view) },
  { key: 'Mod-Alt-g', run: searchCommand('gotoLine') },
  { key: 'Mod-d', run: searchCommand('selectNextOccurrence'), preventDefault: true },
];
