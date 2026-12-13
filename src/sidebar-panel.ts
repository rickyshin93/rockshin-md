import { messages as t } from './locales';
import type { EditorView } from '@codemirror/view';
import { gotoHeading } from './blocks';
import { Host, type MenuEntry } from './mygo';
import { documentHeadings, type Heading, parentDirectory, withinDirectory } from './util';
import type { SidebarOptions, SidebarState } from './sidebar';

const $ = (id: string) => document.getElementById(id)!;
const el = (tag: string, props: Partial<HTMLElement> = {}): HTMLElement => Object.assign(document.createElement(tag), props);

export function createSidebarPanel(view: EditorView, st: SidebarState, { open, report }: SidebarOptions, save: () => void) {
  const { expanded } = st;
  let renaming = '', created = '', listing = 0;
  let listed: { root: string; list: HTMLElement } | undefined;
  const box = $('outline');
  let outlined: readonly Heading[] = [];
  box.onclick = (event) => {
    const row = (event.target as Element).closest('.row');
    if (row?.parentElement !== box) return;
    const index = Array.prototype.indexOf.call(box.children, row);
    gotoHeading(view, outlined, index);
  };

  function outline() {
    const items = documentHeadings(view.state.doc), previous = outlined;
    outlined = items;
    if (!items.length) {
      const message = t.noHeadings();
      if (box.firstElementChild?.tagName !== 'P' || box.textContent !== message)
        box.replaceChildren(el('p', { textContent: message }));
      return;
    }
    if (items === previous) return;
    // Line-number shifts change jump targets, but neither the labels nor the indentation.
    const sameRow = (a: Heading, b: Heading) => a.level === b.level && a.text === b.text;
    let from = 0, oldEnd = previous.length, end = items.length;
    while (from < oldEnd && from < end && sameRow(previous[from], items[from])) from++;
    while (oldEnd > from && end > from && sameRow(previous[oldEnd - 1], items[end - 1])) { oldEnd--; end--; }
    if (from === oldEnd && from === end) return;

    const rows = document.createDocumentFragment();
    for (let i = from; i < end; i++) {
      const h = items[i];
      rows.append(el('div', { className: `row o${h.level}`, textContent: h.text }));
    }
    if (from === 0 && oldEnd === previous.length) {
      box.replaceChildren(rows);
    } else {
      const range = document.createRange();
      range.setStart(box, from);
      range.setEnd(box, oldEnd);
      range.deleteContents();
      range.insertNode(rows);
    }
  }

  // What the menu of a file, a folder, or the tree's empty space does.
  async function menu(target: string, dir: boolean) {
    const folder = dir ? target : parentDirectory(target), root = target === st.root;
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
      expanded.add(folder);
      save();
    } else return;
    await files();
  }

  // Turns a row into a field for the item's new name.
  function rename(row: HTMLElement, target: string, dir: boolean) {
    const name = target.slice(Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\')) + 1), input = Object.assign(document.createElement('input'), { value: name, spellcheck: false });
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
          const previous = [...expanded];
          expanded.clear();
          for (const path of previous) expanded.add(withinDirectory(target, path) ? next + path.slice(target.length) : path);
          save();
        }
        // A new document is opened once it has its name; one that is renamed stays as it is.
        if (!dir && target === created) open(next);
        created = '';
      } catch (err) { report(err); }
      await files();
    };
    input.onkeydown = (e) => {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === 'Enter') void finish(true);
      else if (e.key === 'Escape') void finish(false);
    };
    input.onblur = () => void finish(true);
    requestAnimationFrame(() => { input.focus(); input.setSelectionRange(0, dir || !name.includes('.') ? name.length : name.lastIndexOf('.')); });
  }

  // Folders load when they are opened, so a large tree costs what is shown of it.
  interface Folder { path: string; row: HTMLElement; kids: HTMLElement }
  const fills = new WeakMap<HTMLElement, Promise<unknown>>();
  const rendered = new WeakMap<HTMLElement, { version: string; folders: Folder[] }>();
  function loadFolder({ path, row, kids }: Folder, depth: number) {
    if (expanded.has(path)) {
      row.classList.add('open');
      return fill(kids, path, depth + 1);
    }
    if (row.classList.contains('open')) {
      row.classList.remove('open');
      fills.delete(kids);
      rendered.delete(kids);
      kids.replaceChildren();
    }
  }
  async function fill(parent: HTMLElement, dir: string, depth: number) {
    const previous = rendered.get(parent);
    // A pending rename needs the row data even when the directory is unchanged.
    const pending = Host.listDir(dir, renaming ? '' : previous?.version ?? '').catch((err) => {
      report(err);
      return { version: '', prefix: '', entries: [] };
    });
    fills.set(parent, pending);
    const { version, prefix = '', entries } = await pending;
    if (fills.get(parent) !== pending) return;
    fills.delete(parent);
    const editName = renaming.startsWith(prefix) ? renaming.slice(prefix.length) : '';
    const editing = editName && entries.some((e) => e.name === editName);
    if (previous?.version === version && !editing) {
      await Promise.all(previous.folders.map((folder) => loadFolder(folder, depth)));
      return;
    }
    const rows = document.createDocumentFragment(), folders: Folder[] = [];
    for (const { name, dir = false } of entries) {
      const path = prefix + name;
      const row = el('div', { className: dir ? 'row dir' : 'row file', textContent: name, title: path });
      row.style.paddingLeft = `${10 + depth * 14 + (dir ? 0 : 12)}px`;
      row.oncontextmenu = (ev) => { ev.preventDefault(); ev.stopPropagation(); void menu(path, dir).catch(report); };
      rows.append(row);
      if (!dir) {
        row.classList.toggle('current', path === st.path);
        row.onclick = () => open(path);
      } else {
        const kids = el('div'), folder = { path, row, kids };
        rows.append(kids);
        folders.push(folder);
        row.onclick = () => {
          if (!expanded.delete(path)) expanded.add(path);
          save();
          void loadFolder(folder, depth);
        };
      }
      if (path === renaming) rename(row, path, dir);
    }
    if (!entries.length && !depth) rows.append(el('p', { textContent: t.noMarkdownFiles() }));
    parent.replaceChildren(rows);
    if (editing) rendered.delete(parent);
    else rendered.set(parent, { version, folders });
    await Promise.all(folders.map((folder) => loadFolder(folder, depth)));
  }

  function currentRow(tree: HTMLElement) {
    return tree.querySelector(`.file[title="${CSS.escape(st.path)}"]`);
  }

  function markCurrent(tree: HTMLElement, row: Element | null) {
    for (const old of tree.querySelectorAll('.file.current')) if (old !== row) old.classList.remove('current');
    row?.classList.add('current');
  }

  async function files(rebuild = false) {
    const request = ++listing, root = st.root, pane = $('files');
    const previous = !rebuild && listed?.root === root ? listed.list : undefined;
    if (root) {
      const list = previous ?? el('div', { className: 'tree' });
      await fill(list, root, 0);
      if (request !== listing || root !== st.root) return;
      markCurrent(list, currentRow(list));
      if (previous) return;
      mount(list);
    } else mount();

    function mount(list?: HTMLElement) {
      const setRoot = (root: string) => { st.root = root; save(); void files(); };
      const choose = el('span', { textContent: t.chooseFolder(), title: t.chooseTreeFolder() });
      choose.onclick = () => void Host.chooseFolder().then((dir) => dir && setRoot(dir), report);
      if (!list) {
        listed = undefined;
        return pane.replaceChildren(el('p', { textContent: t.saveShowsFolder() }), choose);
      }
      const head = el('div', { className: 'side-head' }), up = el('span', { textContent: '↑', title: t.parentFolder() }), add = el('span', { textContent: '＋', title: t.newFile() });
      up.onclick = () => setRoot(parentDirectory(st.root));
      add.onclick = () => void menu(st.root, true).catch(report);
      head.append(el('b', { textContent: root.slice(root.lastIndexOf('/') + 1) || '/', title: root }), add, up, choose);
      choose.textContent = '…';
      pane.replaceChildren(head, list);
      listed = { root, list };
      pane.oncontextmenu = (e) => { e.preventDefault(); void menu(st.root, true).catch(report); };
    }
  }

  let searchRoot: string | undefined, searchRequest = 0;
  async function search() {
    const input = $('search-input') as HTMLInputElement, query = input.value, box = $('search-results');
    const request = ++searchRequest, root = searchRoot = st.root;
    if (!root) return box.replaceChildren(el('p', { textContent: t.chooseOrSave() }));
    if (!query.trim()) return box.replaceChildren();
    const current = () => request === searchRequest && root === st.root && query === input.value;
    const hits = await Host.searchFiles(root, query).catch((err) => { if (current()) report(err); });
    if (!hits || !current()) return;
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
  function show(renderOutline = true) {
    if (!st.open) return;
    if (st.tab === 'files') void files();
    else if (st.tab === 'outline' && renderOutline) outline();
    else if (st.tab === 'search' && searchRoot !== undefined && searchRoot !== st.root) {
      $('search-results').replaceChildren();
      void search();
    }
  }
  addEventListener('focus', () => { if (st.open && st.tab === 'files' && !renaming && !$('files').querySelector('input')) void files(); });

  return {
    outline,
    search,
    show,
    refresh() {
      if (!st.open) return;
      if (st.tab === 'search') {
        if ($('search-results').hasChildNodes()) void search();
      } else if (st.tab !== 'files') outline();
      else if (!$('files').querySelector('input')) void files(true);
    },
    reuseTree() {
      if (st.tab !== 'files' || listed?.root !== st.root) return false;
      const tree = listed.list, row = currentRow(tree);
      if (!row && st.path) return false;
      markCurrent(tree, row);
      return true;
    },
  };
}
