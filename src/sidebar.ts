import { messages as t } from './locales';
import type { EditorView } from '@codemirror/view';
import { gotoLine } from './blocks';
import { Host, type MenuEntry } from './mygo';
import { headings } from './util';

type Tab = 'files' | 'outline' | 'search';
// Shared by the windows, so that every one shows the tree as it was left.
interface Saved { open: boolean; tab: Tab; root: string; expanded: string[] }

const $ = (id: string) => document.getElementById(id)!;
const el = (tag: string, props: Partial<HTMLElement> = {}): HTMLElement => Object.assign(document.createElement(tag), props);
const dirOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
const inside = (dir: string, path: string) => path === dir || path.startsWith(dir === '/' ? dir : `${dir}/`);

export interface SidebarOptions {
  /** Opens a file in a tab, at a line if one is given. */
  open(path: string, line?: number): void;
  report(err: unknown): void;
}

/** The panel left of the editor: the file tree of the document's folder, the outline of its headings, and search. */
export function createSidebar(view: EditorView, { open, report }: SidebarOptions) {
  const st: Saved = { open: false, tab: 'outline', root: '', expanded: [], ...JSON.parse(localStorage.getItem('sidebar') ?? '{}') };
  const save = () => localStorage.setItem('sidebar', JSON.stringify(st));
  let path = '', renaming = '', created = '';

  function outline() {
    const items = headings(view.state.doc.iterLines()).map((h) => {
      const item = el('div', { className: `row o${h.level}`, textContent: h.text });
      item.onclick = () => gotoLine(view, h.line);
      return item;
    });
    $('outline').replaceChildren(...items.length ? items : [el('p', { textContent: t.noHeadings() })]);
  }

  // What the menu of a file, a folder, or the tree's empty space does.
  async function menu(target: string, dir: boolean) {
    const folder = dir ? target : dirOf(target), root = target === st.root;
    const entries: MenuEntry[] = [
      { id: 'file', label: t.newFile() }, { id: 'folder', label: t.newFolder() }, { id: '', label: '' },
      ...(root ? [] : [{ id: 'rename', label: t.rename() }, { id: 'trash', label: t.trash() }, { id: '', label: '' }]),
      { id: 'reveal', label: t.showInFolder() },
    ];
    const action = await Host.popup(entries);
    if (action === 'reveal') return Host.reveal(target);
    if (action === 'trash') { if (await Host.trashPath(target)) await files(); return; }
    if (action === 'rename') renaming = target;
    else if (action === 'file' || action === 'folder') {
      // A new item is made under a name of its own, which the user then changes.
      renaming = created = await (action === 'file' ? Host.createFile(folder) : Host.createFolder(folder));
      if (!st.expanded.includes(folder)) st.expanded.push(folder);
      save();
    } else return;
    await files();
  }

  // Turns a row into a field for the item's new name.
  function rename(row: HTMLElement, target: string, dir: boolean) {
    const name = target.slice(target.lastIndexOf('/') + 1), input = Object.assign(document.createElement('input'), { value: name, spellcheck: false });
    renaming = '';
    row.replaceChildren(input);
    row.onclick = null;
    let done = false;
    const finish = async (commit: boolean) => {
      if (done) return;
      done = true;
      try {
        const next = commit && input.value.trim() && input.value !== name ? await Host.renamePath(target, input.value) : target;
        if (next !== target) {
          st.expanded = st.expanded.map((p) => (inside(target, p) ? next + p.slice(target.length) : p));
          save();
        }
        // A new document is opened once it has its name; one that is renamed stays as it is.
        if (!dir && target === created) open(next);
        created = '';
      } catch (err) { report(err); }
      await files();
    };
    input.onkeydown = (e) => { if (e.key === 'Enter') void finish(true); else if (e.key === 'Escape') void finish(false); e.stopPropagation(); };
    input.onblur = () => void finish(true);
    requestAnimationFrame(() => { input.focus(); input.setSelectionRange(0, dir || !name.includes('.') ? name.length : name.lastIndexOf('.')); });
  }

  // Folders load when they are opened, so a large tree costs what is shown of it.
  async function fill(parent: HTMLElement, dir: string, depth: number) {
    const entries = await Host.listDir(dir).catch((err) => { report(err); return []; });
    parent.replaceChildren();
    for (const e of entries) {
      const row = el('div', { className: e.dir ? 'row dir' : 'row file', textContent: e.name, title: e.path });
      row.style.paddingLeft = `${10 + depth * 14 + (e.dir ? 0 : 12)}px`;
      row.oncontextmenu = (ev) => { ev.preventDefault(); ev.stopPropagation(); void menu(e.path, e.dir).catch(report); };
      parent.append(row);
      if (!e.dir) {
        row.classList.toggle('current', e.path === path);
        row.onclick = () => open(e.path);
      } else {
        const kids = el('div');
        parent.append(kids);
        const isOpen = () => st.expanded.includes(e.path);
        row.classList.toggle('open', isOpen());
        row.onclick = () => {
          st.expanded = isOpen() ? st.expanded.filter((p) => p !== e.path) : [...st.expanded, e.path];
          save();
          row.classList.toggle('open', isOpen());
          if (isOpen()) void fill(kids, e.path, depth + 1); else kids.replaceChildren();
        };
        if (isOpen()) await fill(kids, e.path, depth + 1);
      }
      if (e.path === renaming) rename(row, e.path, e.dir);
    }
    if (!entries.length && !depth) parent.append(el('p', { textContent: t.noMarkdownFiles() }));
  }

  async function files() {
    const setRoot = (root: string) => { st.root = root; save(); void files(); };
    const choose = el('span', { textContent: t.chooseFolder(), title: t.chooseTreeFolder() });
    choose.onclick = () => void Host.chooseFolder().then((dir) => dir && setRoot(dir), report);
    if (!st.root) return $('files').replaceChildren(el('p', { textContent: t.saveShowsFolder() }), choose);
    const head = el('div', { className: 'side-head' }), up = el('span', { textContent: '↑', title: t.parentFolder() }), add = el('span', { textContent: '＋', title: t.newFile() }), list = el('div', { className: 'tree' });
    up.onclick = () => setRoot(dirOf(st.root));
    add.onclick = () => void menu(st.root, true).catch(report);
    head.append(el('b', { textContent: st.root.slice(st.root.lastIndexOf('/') + 1) || '/', title: st.root }), add, up, choose);
    choose.textContent = '…';
    await fill(list, st.root, 0);
    $('files').replaceChildren(head, list);
    $('files').oncontextmenu = (e) => { e.preventDefault(); void menu(st.root, true).catch(report); };
  }

  async function search() {
    const query = ($('search-input') as HTMLInputElement).value, box = $('search-results');
    if (!st.root) return box.replaceChildren(el('p', { textContent: t.chooseOrSave() }));
    if (!query.trim()) return box.replaceChildren();
    const hits = await Host.searchFiles(st.root, query).catch((err) => { report(err); return []; });
    const rows: HTMLElement[] = [];
    let file = '';
    for (const hit of hits) {
      if (hit.path !== file) {
        file = hit.path;
        rows.push(el('div', { className: 'hit-file', textContent: hit.name, title: hit.path }));
      }
      const row = el('div', { className: 'row hit', textContent: hit.text, title: t.lineNumber(hit.line) });
      row.onclick = () => open(hit.path, hit.line);
      rows.push(row);
    }
    box.replaceChildren(...rows.length ? rows : [el('p', { textContent: t.noSearchResults() })]);
    if (hits.length >= 300) box.append(el('p', { textContent: t.searchLimit() }));
  }
  ($('search-input') as HTMLInputElement).onkeydown = (e) => { if (e.key === 'Enter') void search(); };

  function show() {
    $('sidebar').hidden = !st.open;
    for (const tab of ['files', 'outline', 'search'] as const) {
      $(tab).hidden = st.tab !== tab;
      document.querySelector(`#side-tabs [data-tab="${tab}"]`)!.classList.toggle('on', st.tab === tab);
    }
    if (!st.open) return;
    if (st.tab === 'files') void files();
    else if (st.tab === 'outline') outline();
  }
  // Only on the user's asking: the panel is shown again whenever the document changes, and typing must stay in the editor.
  const focusSearch = () => { if (st.open && st.tab === 'search') ($('search-input') as HTMLInputElement).select(); };

  /** Shows a tab, or hides the panel if it shows that tab already; without a tab, shows or hides the panel. */
  function toggle(tab?: Tab) {
    st.open = tab ? !(st.open && st.tab === tab) || tab === 'search' : !st.open;
    if (tab) st.tab = tab;
    save();
    show();
    focusSearch();
  }

  $('side-toggle').onclick = () => toggle();
  for (const b of document.querySelectorAll<HTMLElement>('#side-tabs [data-tab]')) b.onclick = () => { st.tab = b.dataset.tab as Tab; save(); show(); focusSearch(); };
  addEventListener('focus', () => { if (st.open && st.tab === 'files' && !renaming && !$('files').querySelector('input')) void files(); });

  return {
    toggle,
    refresh() {
      if (!st.open) return;
      if (st.tab === 'search') {
        if ($('search-results').hasChildNodes()) void search();
      } else if (!$('files').querySelector('input') || st.tab !== 'files') {
        show();
      }
    },
    /** The folder the tree shows, which searching and opening by name go through. */
    root: () => st.root,
    /** The document changed: its outline follows. */
    update() { if (st.open && st.tab === 'outline') outline(); },
    /** The document is this file now: the tree shows its folder, opened down to it, unless it shows a folder around it. */
    setPath(next: string) {
      if (next === path) return;
      path = next;
      if (next) {
        const dir = dirOf(next);
        if (!st.root || !inside(st.root, dir)) st.root = dir;
        for (let d = dir; d !== st.root && inside(st.root, d); d = dirOf(d)) if (!st.expanded.includes(d)) st.expanded.push(d);
        save();
      }
      show();
    },
  };
}
