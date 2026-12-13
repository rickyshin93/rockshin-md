import type { EditorView } from '@codemirror/view';
import type { createSidebarPanel } from './sidebar-panel';
import { parentDirectory, withinDirectory } from './util';

type Tab = 'files' | 'outline' | 'search';

export interface SidebarState {
  open: boolean;
  tab: Tab;
  root: string;
  expanded: Set<string>;
  path: string;
}

export interface SidebarOptions {
  open(path: string, line?: number): void;
  report(err: unknown): void;
}

const $ = (id: string) => document.getElementById(id)!;
const tabs = ['files', 'outline', 'search'] as const;

/** Keep the folder choice available for quick open even when the panel has never been opened. */
export function prepareSidebar(options: SidebarOptions) {
  const { open = false, tab = 'outline', root = '', expanded = [] } = JSON.parse(localStorage.getItem('sidebar') ?? '{}');
  const st: SidebarState = { open, tab, root, expanded: new Set(expanded), path: '' };
  let module: Promise<typeof import('./sidebar-panel')> | undefined;
  const load = () => module ??= import('./sidebar-panel');
  if (open) void load().catch(options.report);
  return (view: EditorView) => createSidebar(view, options, st, load);
}

function createSidebar(view: EditorView, options: SidebarOptions, st: SidebarState, load: () => Promise<typeof import('./sidebar-panel')>) {
  const save = () => localStorage.setItem('sidebar', JSON.stringify({ open: st.open, tab: st.tab, root: st.root, expanded: [...st.expanded] }));
  type Panel = ReturnType<typeof createSidebarPanel>;
  let panel: Panel | undefined, loading: Promise<Panel> | undefined;

  const use = (fn: (panel: Panel) => void) => {
    if (panel) fn(panel);
    else void (loading ??= load().then(({ createSidebarPanel }) =>
      panel = createSidebarPanel(view, st, options, save),
    )).then(fn).catch(options.report);
  };
  function show(renderOutline = true) {
    $('sidebar').hidden = !st.open;
    if (!st.open) return;
    for (const tab of tabs) {
      $(tab).hidden = st.tab !== tab;
      document.querySelector(`#side-tabs [data-tab="${tab}"]`)!.classList.toggle('on', st.tab === tab);
    }
    use((panel) => panel.show(renderOutline));
  }
  function focusSearch() {
    if (st.open && st.tab === 'search') ($('search-input') as HTMLInputElement).select();
  }
  function toggle(tab?: Tab) {
    st.open = tab ? !(st.open && st.tab === tab) || tab === 'search' : !st.open;
    if (tab) st.tab = tab;
    save();
    show();
    focusSearch();
  }
  $('side-toggle').onclick = () => toggle();
  $('search-input').onkeydown = (e) => { if (!e.isComposing && e.key === 'Enter') use((panel) => void panel.search()); };
  $('search-input').oninput = () => $('search-results').replaceChildren();
  for (const b of document.querySelectorAll<HTMLElement>('#side-tabs [data-tab]')) b.onclick = () => {
    st.tab = b.dataset.tab as Tab;
    save();
    show();
    focusSearch();
  };

  return {
    toggle,
    refresh() { panel?.refresh(); },
    root: () => st.root,
    update() {
      if (st.open && st.tab === 'outline') use((panel) => {
        if (st.open && st.tab === 'outline') panel.outline();
      });
    },
    setPath(next: string, returning: boolean, deferOutline = false) {
      if (next === st.path) return;
      st.path = next;
      const { root, expanded } = st, size = expanded.size;
      if (next) {
        const dir = parentDirectory(next);
        if (!root || !withinDirectory(root, dir)) st.root = dir;
        for (let d = dir; d !== st.root && withinDirectory(st.root, d); d = parentDirectory(d)) expanded.add(d);
      }
      const treeChanged = root !== st.root || size !== expanded.size;
      if (treeChanged) save();
      if (st.open && !(returning && !treeChanged && panel?.reuseTree())) show(!deferOutline);
    },
  };
}
