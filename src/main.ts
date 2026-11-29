import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import { onFileDrop, onLocaleChange } from 'mygo-runtime';
import { translateShell } from './i18n';
import { messages as t } from './locales';
import { gotoLine, refreshTocs, refreshWidgets } from './blocks';
import { commands, createEditor, syncMode, toggleSource } from './editor';
import { buildHTML, preparePrint } from './export';
import { type Doc, events, Host, type TabState } from './mygo';
import { createPalette } from './palette';
import { toFragment } from './render';
import { createPrefs } from './prefs';
import { applySettings, settings } from './settings';
import { createSidebar } from './sidebar';
import { countWords, headings, imgAttrs, setBaseDir, slug } from './util';

const $ = (id: string) => document.getElementById(id)!;
const isImage = (name: string) => /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico|heic|tiff)$/i.test(name);
const dirOf = (path: string) => {
  const slash = path.lastIndexOf('/');
  return path.slice(0, /^[a-z]:/i.test(path) ? Math.max(slash, path.lastIndexOf('\\')) : slash);
};

let toastTimer = 0;
function toast(text: string, onClick?: () => void) {
  const el = $('toast');
  el.textContent = text;
  el.onclick = onClick ?? null;
  el.classList.toggle('action', !!onClick);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
}
// A canceled dialog is not an error worth a message.
const report = (err: unknown) => { if (!/cancel/i.test(String(err))) toast(String((err as Error)?.message ?? err)); };

// The window has one editor. A tab keeps the state its document was left in: text, history, selection, scroll.
interface Tab { state?: EditorState; synced: string; scroll: number }
const tabs = new Map<number, Tab>();
let docs: Doc[] = [], active = 0, goActive = 0;
const doc = () => docs.find((d) => d.id === active);
// Draft labels are stored in their original form for session compatibility.
const tabName = (d: Doc) => d.path ? d.name : t.untitled() + d.name.replace(/^未命名/, '');

translateShell();

const { view, newState, refreshLocale } = createEditor($('editor'), {
  onChange() {
    dirty.add(active);
    clearTimeout(pushTimer);
    // A large document is sent once typing pauses; a small one right away.
    if (view.state.doc.length > 100_000) pushTimer = setTimeout(push, 300);
    else void push();
    clearTimeout(metaTimer);
    metaTimer = setTimeout(updateMeta, 400);
  },
  onImages: (files) => { const id = active; void insertImages(files.map(async (f) => Host.saveImage(id, f.name || 'image.png', await base64(f)))); },
  onSelect: () => showWords(),
  onLink: (url) => void follow(url).catch(report),
});
const sidebar = createSidebar(view, { open: (path, line) => void openAt(path, { line }).catch(report), report });
const prefs = createPrefs(report), palette = createPalette((path) => void openAt(path).catch(report), report);

// The documents in Go follow the editor. One call at a time, so that an older text never lands after a newer one.
const dirty = new Set<number>();
let pushTimer = 0, pushing: Promise<void> | undefined;
function push(): Promise<void> {
  clearTimeout(pushTimer);
  // Cleared a tick later, not by the function itself: it can finish before `pushing` is even assigned.
  return pushing ??= drain().catch(report).finally(() => {
    pushing = undefined;
    if (dirty.size) void push();
  });
}
async function drain() {
  for (let id: number | undefined; (id = dirty.values().next().value) !== undefined;) {
    dirty.delete(id);
    const tab = tabs.get(id), text = (id === active ? view.state : tab?.state)?.sliceDoc();
    if (!tab || text === undefined || text === tab.synced) continue;
    await Host.setContent(id, text);
    tab.synced = text;
  }
}

// Shows a document in the editor, leaving the one it showed as it is for when its tab is chosen again.
async function show(id: number) {
  if (id === active || !docs.some((d) => d.id === id)) return;
  let next = tabs.get(id);
  if (!next) tabs.set(id, next = { synced: '', scroll: 0 });
  if (!next.state) next.state = newState(next.synced = await Host.content(id));
  const prev = tabs.get(active);
  if (prev) {
    prev.state = view.state;
    prev.scroll = view.scrollDOM.scrollTop;
    dirty.add(active);
  }
  active = id;
  setBaseDir(dirOf(doc()?.path ?? ''));
  view.setState(next.state);
  if (refreshLocale()) refreshWidgets(view);
  syncMode(view);
  view.requestMeasure({ read() {}, write: () => { view.scrollDOM.scrollTop = next.scroll; } });
  view.focus();
  void push();
  chrome();
  updateMeta();
  if (pending) jump(pending);
}

// Where to go in a document: a line, or the heading of an anchor.
interface Jump { line?: number; anchor?: string }
let pending: Jump | undefined;
function jump({ line, anchor }: Jump) {
  pending = undefined;
  const target = anchor === undefined ? line : headings(view.state.doc.iterLines()).find((h) => slug(h.text) === slug(anchor))?.line;
  if (target && target <= view.state.doc.lines) gotoLine(view, target);
}
// Opens a file in a tab and goes to a place in it, once the tab shows it.
async function openAt(path: string, to?: Jump) {
  pending = to;
  try {
    await Host.openPath(path);
    await queue;
    // Showing the document made the jump; one that was showing already makes it here.
    if (pending && doc()?.name === path.slice(path.lastIndexOf('/') + 1)) jump(pending);
  } catch (err) {
    pending = undefined;
    throw err;
  }
}
// Follows a link: to the web, to a heading of this document, or to another document.
async function follow(url: string) {
  if (/^(https?:|mailto:)/i.test(url)) return Host.openLink(url);
  const hash = url.indexOf('#'), file = decodeURIComponent(hash < 0 ? url : url.slice(0, hash)), anchor = hash < 0 ? undefined : decodeURIComponent(url.slice(hash + 1));
  // Links of rendered HTML name their targets with the prefix its ids were given.
  if (!file) return jump({ anchor: anchor?.replace(/^user-content-/, '') });
  if (!/\.(md|markdown|txt)$/i.test(file)) return;
  const dir = dirOf(doc()?.path ?? '');
  if (!file.startsWith('/') && !dir) throw Error(t.saveBeforeLink());
  await openAt(file.startsWith('/') ? file : `${dir}/${file}`, anchor === undefined ? undefined : { anchor });
}

// The menu of an image, whose source, Markdown or an <img> tag, starts at a position.
async function imageMenu(pos: number) {
  const id = active, rest = view.state.sliceDoc(pos, view.state.doc.lineAt(pos).to);
  const m = /^!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?[^)]*\)|^<img\b[^>]*>/i.exec(rest);
  if (!m) return;
  const img = m[2] === undefined ? imgAttrs(m[0]) : { src: m[2], alt: m[1], width: '' };
  let file = img.src;
  try { file = decodeURIComponent(file); } catch { /* not percent-encoded */ }
  const local = !/^(https?:|data:|\/\/)/i.test(img.src);
  const action = await Host.popup([
    { id: '', label: t.imageZoom(), submenu: [25, 33, 50, 67, 80, 100].map((z) => ({ id: `zoom:${z}`, label: `${z}%`, checked: img.width === `${z}%` || (z === 100 && !img.width) })) },
    { id: '', label: '' },
    { id: 'copy', label: t.copyImage(), disabled: !local }, { id: 'copy-src', label: t.copyImageAddress() }, { id: 'reveal', label: t.showInFolder(), disabled: !local },
    { id: '', label: '' },
    { id: 'delete', label: t.deleteImage() },
  ]);
  const replace = (insert: string) => view.dispatch({ changes: { from: pos, to: pos + m[0].length, insert } });
  if (action.startsWith('zoom:')) {
    const zoom = action.slice(5);
    // Markdown has no way to size an image: one that isn't full size is written as HTML.
    replace(zoom === '100' ? `![${img.alt}](${img.src})` : `<img src="${img.src}" alt="${img.alt.replace(/"/g, '&quot;')}" width="${zoom}%">`);
  } else if (action === 'copy') await Host.copyImage(id, file);
  else if (action === 'copy-src') await Host.copyText(img.src);
  else if (action === 'reveal') await Host.revealImage(id, file);
  else if (action === 'delete') {
    replace('');
    // Its file goes to the Trash too, if it is in the images folder and nothing else uses it.
    if (local && !file.startsWith('/')) { await push(); await Host.cleanImages(id, file); }
  }
}
view.dom.addEventListener('image-menu', (e) => void imageMenu((e as CustomEvent<number>).detail).catch(report));

const tabStrip = $('tabs');

function revealActiveTab() {
  const selected = tabStrip.querySelector('.on');
  if (!selected) return;
  const tab = selected.getBoundingClientRect(), strip = tabStrip.getBoundingClientRect();
  if (tab.left < strip.left) tabStrip.scrollLeft += tab.left - strip.left;
  else if (tab.right > strip.right) tabStrip.scrollLeft += tab.right - strip.right;
}

function markClippedName(label: Element) {
  label.classList.toggle('clipped', label.scrollWidth > label.clientWidth);
}

const tabLayout = new ResizeObserver((entries) => {
  for (const { target } of entries) {
    if (target === tabStrip) revealActiveTab();
    else markClippedName(target);
  }
});
tabLayout.observe(tabStrip);
tabStrip.addEventListener('wheel', (event) => {
  // Trackpads already scroll horizontally. Map a vertical mouse wheel only when the tabs overflow.
  const { deltaMode, deltaX, deltaY, ctrlKey, metaKey } = event;
  if (deltaX || !deltaY || ctrlKey || metaKey || tabStrip.scrollWidth <= tabStrip.clientWidth) return;
  const unit = deltaMode === WheelEvent.DOM_DELTA_LINE ? tabStrip.clientHeight
    : deltaMode === WheelEvent.DOM_DELTA_PAGE ? tabStrip.clientWidth : 1;
  event.preventDefault();
  tabStrip.scrollLeft += deltaY * unit;
}, { passive: false });

// What surrounds the editor follows the active document.
function chrome() {
  const d = doc();
  $('conflict').hidden = !d?.conflict;
  sidebar.setPath(d?.path ?? '');
  // The tabs are made anew only when there are others: one being pressed must stay, or a drag
  // that starts with the press has nothing to drag.
  const previousActive = tabStrip.querySelector<HTMLElement>('.on')?.dataset.id;
  const ids = docs.map((d) => String(d.id));
  const tabsChanged = ids.join() !== [...tabStrip.children].map((el) => (el as HTMLElement).dataset.id).join();
  if (tabsChanged) {
    for (const tab of tabStrip.children) tabLayout.unobserve(tab.firstElementChild!);
    tabStrip.replaceChildren(...docs.map(makeTab));
  }
  docs.forEach((d, i) => {
    const tab = tabStrip.children[i] as HTMLElement;
    const name = tabName(d);
    tab.title = d.path || name;
    tab.classList.toggle('on', d.id === active);
    tab.classList.toggle('edited', d.edited);
    tab.classList.toggle('draft', !d.path);
    const label = tab.firstElementChild!;
    if (label.textContent !== name) {
      label.textContent = name;
      if (!tabsChanged) queueMicrotask(() => markClippedName(label));
    }
    (tab.lastElementChild as HTMLElement).title = t.closeTab();
  });
  if (tabsChanged || previousActive !== String(active)) revealActiveTab();
}

function makeTab({ id }: Doc) {
  const tab = Object.assign(document.createElement('div'), { className: 'tab', draggable: true });
  tab.dataset.id = String(id);
  const label = Object.assign(document.createElement('span'), { className: 'name' });
  tab.append(label, Object.assign(document.createElement('span'), { className: 'close' }));
  tabLayout.observe(label);
  tab.onmousedown = (e) => {
    if (e.button === 1 || (e.target as Element).className === 'close') { e.preventDefault(); void closeTab(id).catch(report); }
    else if (e.button === 0) activate(id);
  };
  tab.ondragstart = (e) => e.dataTransfer!.setData('text/x-tab', String(id));
  tab.ondragover = (e) => { if (e.dataTransfer!.types.includes('text/x-tab')) e.preventDefault(); };
  tab.ondrop = (e) => { e.preventDefault(); void Host.moveTab(Number(e.dataTransfer!.getData('text/x-tab')), [...tab.parentElement!.children].indexOf(tab)); };
  return tab;
}

// Tabs change one after another: a document's text is fetched in between.
let queue: Promise<unknown> = Promise.resolve();
const queued = (fn: () => Promise<void>) => { queue = queue.then(fn).catch(report); return queue; };

// Go hears of the tabs chosen in the order they were chosen: calls made at once could arrive either way round,
// and Go would then name a tab the user has already left.
let told: Promise<unknown> = Promise.resolve();
function activate(id: number) {
  void queued(() => show(id));
  told = told.then(() => Host.activate(id)).catch(report);
}
async function closeTab(id: number) {
  await push();
  await Host.closeTab(id);
}

// Go tells the tabs whenever they change. Its active tab is taken when it changes there, as on opening
// a file: between the user choosing a tab and Go hearing of it, Go still names the one before.
function apply(st: TabState) {
  return queued(async () => {
    const before = doc()?.path;
    docs = st.tabs;
    for (const id of tabs.keys()) if (!docs.some((d) => d.id === id)) tabs.delete(id);
    const follow = st.active !== goActive || !doc();
    goActive = st.active;
    if (follow && st.active !== active) return show(st.active);
    if (doc()?.path !== before) {
      setBaseDir(dirOf(doc()?.path ?? ''));
      refreshWidgets(view);
    }
    chrome();
  });
}
events.tabs.on((st) => void apply(st));

// Another app changed a document's file, or the user gave up their changes for it.
events.reload.on(({ id, text }) => {
  const tab = tabs.get(id), old = (id === active ? view.state : tab?.state)?.sliceDoc();
  // What was typed since Go last heard from the editor is on its way there, and wins over the file.
  if (!tab || old === undefined || old === text || old !== tab.synced) return;
  tab.synced = text;
  if (id !== active) return void (tab.state = undefined);
  // Only what differs is replaced, so the cursor stays where it is.
  let a = 0, b = 0;
  while (a < old.length && a < text.length && old[a] === text[a]) a++;
  while (b < old.length - a && b < text.length - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b++;
  view.dispatch({ changes: { from: a, to: old.length - b, insert: text.slice(a, text.length - b) } });
});
$('conflict-revert').onclick = () => void Host.revert(active).catch(report);
$('conflict-keep').onclick = () => void Host.keepMine(active).catch(report);
$('new-tab').onclick = () => void Host.newTab();

// Leaving the window saves; coming back looks for what other apps changed meanwhile.
addEventListener('blur', () => void push().then(() => Host.flush()));
addEventListener('focus', () => void Host.check());

let metaTimer = 0, total = 0;
function updateMeta() {
  total = countWords(view.state.sliceDoc());
  showWords();
  sidebar.update();
  refreshTocs(view);
}
// The size of the document and how long it takes to read, or of what is selected.
function showWords() {
  const { from, to } = view.state.selection.main;
  $('words').textContent = from === to
    ? t.wordStatus(total, Math.max(1, Math.round(total / 400)))
    : t.wordSelection(countWords(view.state.sliceDoc(from, to)), total);
}

// Images are stored next to the document, so an untitled one is saved first.
async function insertImages(images: Promise<string>[], pos = view.state.selection.main.head) {
  try {
    if (!doc()?.path) await Host.save(active);
    const text = (await Promise.all(images)).map((path) => `![](${encodeURI(path)})`).join('\n');
    view.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length } });
  } catch (err) { report(err); }
}
const base64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve((reader.result as string).split(',')[1]);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});
onFileDrop(({ paths, x, y }) => {
  for (const path of paths) if (/\.(md|markdown|txt)$/i.test(path)) Host.openPath(path).catch(report);
  const images = paths.filter(isImage), id = active;
  if (images.length) void insertImages(images.map((p) => Host.importImage(id, p)), view.posAtCoords({ x, y }) ?? undefined);
});

const step = (by: number) => { if (docs.length > 1) activate(docs[(docs.findIndex((d) => d.id === active) + by + docs.length) % docs.length].id); };
const actions: Record<string, () => unknown> = {
  // What the format and paragraph menus do to the text.
  ...Object.fromEntries(Object.entries(commands).map(([name, run]) => [name, () => { view.focus(); run(view); }])),
  async image() {
    const id = active, paths = await Host.pickImages();
    if (paths.length) await insertImages(paths.map((p) => Host.importImage(id, p)));
  },
  settings: () => prefs.open(),
  'focus-mode': () => Host.setSettings({ ...settings, focus: !settings.focus }),
  typewriter: () => Host.setSettings({ ...settings, typewriter: !settings.typewriter }),
  'quick-open': () => palette.open(sidebar.root()),
  search: () => sidebar.toggle('search'),
  async 'export-html'() {
    await push();
    const name = doc()?.name ?? '', path = await Host.saveHTML(active, await buildHTML(view.state.sliceDoc(), name.replace(/\.[^.]+$/, '')));
    if (path) toast(t.exported(path.split(/[/\\]/).at(-1)!), () => void Host.reveal(path));
  },
  async 'clean-images'() {
    await push();
    const n = await Host.cleanImages(active, '');
    toast(n ? t.imagesRemoved(n) : t.noUnusedImages());
  },
  'new-tab': () => Host.newTab(),
  open: () => Host.openDialog(),
  save: () => push().then(() => Host.save(active)),
  'save-as': () => push().then(() => Host.saveAs(active)),
  'close-tab': () => closeTab(active),
  'close-window': () => push().then(() => Host.closeWindow()),
  'next-tab': () => step(1),
  'prev-tab': () => step(-1),
  source: () => toggleSource(view),
  sidebar: () => sidebar.toggle(),
  files: () => sidebar.toggle('files'),
  outline: () => sidebar.toggle('outline'),
  async 'export-pdf'() {
    await push();
    await preparePrint(view.state.sliceDoc());
    const path = await Host.exportPDF(active);
    if (path) toast(t.exported(path.split(/[/\\]/).at(-1)!), () => void Host.reveal(path));
  },
  async print() {
    await preparePrint(view.state.sliceDoc());
    await Host.print();
  },
};
events.menu.on((action) => void Promise.resolve(actions[action]?.()).catch(report));

// Links of rendered HTML open in the browser; the window never navigates away.
document.addEventListener('click', (e) => {
  const a = (e.target as Element).closest?.('a[href]');
  if (!a) return;
  e.preventDefault();
  void follow(a.getAttribute('href')!).catch(report);
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => refreshWidgets(view));

onLocaleChange(() => {
  translateShell();
  refreshLocale();
  refreshWidgets(view);
  chrome();
  showWords();
  sidebar.refresh();
  palette.refresh();
  prefs.refresh();
});

// The preferences are the same in every window: Go tells them all when one changes them.
applySettings(await Host.getSettings());
events.settings.on((next) => {
  applySettings(next);
  refreshWidgets(view);
  prefs.refresh();
});
document.head.append(Object.assign(document.createElement('style'), { textContent: await Host.customCSS() }));

await apply(await Host.session());

// What the smoke test drives.
Object.assign(globalThis, { __app: {
  view, actions, preparePrint, buildHTML, toFragment, Host, activate, follow, id: () => active, settings,
  tabs: () => ({ names: docs.map(tabName), active: doc() && tabName(doc()!), edited: docs.filter((d) => d.edited).map(tabName) }),
  parsed: () => syntaxTree(view.state).length === view.state.doc.length,
} });
