import { messages as t } from './locales';
import { type Entry, Host } from './mygo';
import { fuzzy } from './util';

const $ = (id: string) => document.getElementById(id)!;

/** The quick-open list: the documents under a folder, narrowed as their names are typed. */
export function createPalette(open: (path: string) => void, report: (err: unknown) => void) {
  const box = $('palette'), input = $('palette-input') as HTMLInputElement, list = $('palette-list');
  let files: Entry[] = [], shown: Entry[] = [], at = 0;

  function render() {
    const q = input.value.trim();
    shown = files.map((f) => ({ f, score: fuzzy(q, f.name) })).filter((x) => x.score > -Infinity)
      .sort((a, b) => b.score - a.score).slice(0, 50).map((x) => x.f);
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
  const close = () => { box.hidden = true; };
  function choose(i: number) {
    close();
    if (shown[i]) open(shown[i].path);
  }

  input.oninput = () => { at = 0; render(); };
  input.onblur = close;
  input.onkeydown = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'Enter') choose(at);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { at = Math.max(0, Math.min(shown.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))); render(); }
    else return;
    e.preventDefault();
  };

  return {
    refresh() { if (!box.hidden) render(); },
    /** Shows the list for a folder. */
    async open(root: string) {
      if (!root) return report(t.chooseOrSave());
      files = await Host.listFiles(root).catch((err) => { report(err); return []; });
      input.value = '';
      at = 0;
      box.hidden = false;
      render();
      input.focus();
    },
  };
}
