import { messages as t } from './locales';
import type { Entry } from './mygo';
import { fuzzy } from './util';

const $ = (id: string) => document.getElementById(id)!;

/** The quick-open list: the documents under a folder, narrowed as their names are typed. */
export function createPalette(open: (path: string) => void) {
  const box = $('palette'), input = $('palette-input') as HTMLInputElement, list = $('palette-list');
  type IndexedFile = { file: Entry; key: string };
  let files: IndexedFile[] = [], narrowed: IndexedFile[] = [], previous = '', shown: Entry[] = [], at = 0;

  function render() {
    const q = input.value.trim().toLowerCase();
    if (!q) {
      narrowed = files;
      shown = files.slice(0, 50).map(({ file }) => file);
    } else {
      const matches: { item: IndexedFile; score: number }[] = [];
      for (const item of q.startsWith(previous) ? narrowed : files) {
        const score = fuzzy(q, item.key);
        if (score > -Infinity) matches.push({ item, score });
      }
      // Keep this order for ties when the user types a longer query.
      narrowed = matches.map(({ item }) => item);
      shown = matches.sort((a, b) => b.score - a.score).slice(0, 50).map(({ item }) => item.file);
    }
    previous = q;
    at = Math.min(at, Math.max(0, shown.length - 1));
    list.replaceChildren(...shown.map((f, i) => {
      const slash = f.name.lastIndexOf('/'), row = Object.assign(document.createElement('div'), { className: i === at ? 'on' : '' });
      row.append(f.name.slice(slash + 1), Object.assign(document.createElement('small'), { textContent: f.name.slice(0, Math.max(0, slash)) }));
      row.onmousedown = (e) => { e.preventDefault(); choose(i); };
      return row;
    }));
    if (!shown.length) list.append(Object.assign(document.createElement('p'), { textContent: files.length ? t.noMatchingFiles() : t.noMarkdownFiles() }));
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }
  let returnFocus: HTMLElement | null = null;
  const close = () => { box.hidden = true; };
  function choose(i: number) {
    if (!shown[i]) return;
    close();
    returnFocus?.focus({ preventScroll: true });
    open(shown[i].path);
  }
  function moveSelection(by: number) {
    if (!shown.length) return;
    list.children[at].classList.remove('on');
    at = Math.max(0, Math.min(shown.length - 1, at + by));
    const row = list.children[at];
    row.classList.add('on');
    row.scrollIntoView({ block: 'nearest' });
  }

  input.oninput = () => { at = 0; render(); };
  input.onblur = close;
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') { close(); returnFocus?.focus({ preventScroll: true }); }
    else if (e.key === 'Enter') choose(at);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') moveSelection(e.key === 'ArrowDown' ? 1 : -1);
    else return;
    e.preventDefault();
  };

  return {
    refresh() { if (!box.hidden) render(); },
    /** Shows the list for a folder. */
    open(entries: Entry[]) {
      if (box.hidden) returnFocus = document.activeElement as HTMLElement | null;
      files = entries.map((file) => ({ file, key: file.name.toLowerCase() }));
      input.value = '';
      at = 0;
      box.hidden = false;
      render();
      input.focus();
    },
  };
}
