import { startup } from './startup';
import { syntaxTree } from '@codemirror/language';
import type { EditorState, Text } from '@codemirror/state';
import { onFileDrop, onLocaleChange } from 'mygo-runtime';
import { translateShell } from './i18n';
import { messages as t } from './locales';
import { gotoLine, refreshTocs, refreshWidgets } from './blocks';
import { commands, prepareEditor, syncMode, toggleSource, updateDiskText } from './editor';
import { type Doc, events, Host, type Reloaded, type TabState } from './mygo';
import type { createPalette } from './palette';
import { loadMarkdown } from './render';
import type { createPrefs } from './prefs';
import { applySettings, settings } from './settings';
import { prepareSidebar } from './sidebar';
import { countSelectionWords, countWords, documentHeadings, imgAttrs, scanWordCount, setBaseDir, slug, synchronousWordCountLimit } from './util';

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
interface Tab { state?: EditorState; synced: string; syncedDoc?: Text; scroll: number }
const tabs = new Map<number, Tab>();
let docs: Doc[] = [], active = 0, goActive = 0;
const byID = new Map<number, Doc>();
function setDocs(next: Doc[]) {
  docs = next;
  byID.clear();
  for (const d of next) byID.set(d.id, d);
}
const doc = () => byID.get(active);
// Draft labels are stored in their original form for session compatibility.
const tabName = (d: Doc) => d.path ? d.name : t.untitled() + d.name.replace(/^未命名/, '');

const preparePrint = async (text: string) => (await import('./export')).preparePrint(text);
const buildHTML = async (text: string, title: string) => (await import('./export')).buildHTML(text, title);

// Retain events that arrive while Go is returning the first document and preferences.
let finishStartup!: () => void;
const ready = new Promise<void>((resolve) => { finishStartup = resolve; });
// Tabs change one after another: a document's text may be fetched in between.
let queue: Promise<unknown> = ready;
const queued = (fn: () => Promise<void>) => { queue = queue.then(fn).catch(report); return queue; };
events.tabs.on((st) => void queued(() => apply(st)));
events.reload.on((change) => void ready.then(() => reload(change)).catch(report));
events.menu.on((action) => void ready.then(() => actions[action]?.()).catch(report));
events.settings.on((next) => void ready.then(() => {
  if (applySettings(next)) refreshWidgets(view);
  prefs?.refresh();
}).catch(report));

translateShell();
const mountSidebar = prepareSidebar({ open: (path, line) => void openAt(path, { line }).catch(report), report });
const mountEditor = prepareEditor({
  onChange() {
    if (!applyingReload) {
      dirty.add(active);
      clearTimeout(pushTimer);
      // A large document is sent once typing pauses; a small one right away.
      if (view.state.doc.length > 100_000) pushTimer = setTimeout(push, 300);
      else void push();
    }
    clearTimeout(metaTimer);
    metaTimer = setTimeout(updateMeta, 400);
  },
  onImages: (files) => { const id = active; void insertImages(files.map(async (f) => Host.saveImage(id, f.name || 'image.png', await base64(f)))); },
  onSelect: () => showWords(),
  onLink: (url) => void follow(url).catch(report),
});
const initial = await startup.catch(report);
const text = initial?.session.text ?? '';
if (initial) {
  setDocs(initial.session.tabs);
  active = goActive = initial.session.active;
  setBaseDir(dirOf(doc()?.path ?? ''));
  applySettings(initial.settings);
  if (initial.css) document.head.append(Object.assign(document.createElement('style'), { textContent: initial.css }));
}
const { view, newState, refreshLocale } = mountEditor($('editor'), text);
if (active) tabs.set(active, { state: view.state, synced: text, syncedDoc: view.state.doc, scroll: 0 });
const sidebar = mountSidebar(view);
let prefs: ReturnType<typeof createPrefs> | undefined;
let palette: ReturnType<typeof createPalette> | undefined;

// The documents in Go follow the editor. One call at a time, so that an older text never lands after a newer one.
const dirty = new Set<number>();
let pushTimer = 0, pushing: Promise<void> | undefined;
let applyingReload = false;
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
    const tab = tabs.get(id), state = id === active ? view.state : tab?.state;
    if (!tab || !state || state.doc === tab.syncedDoc) continue;
    const text = state.sliceDoc();
    if (text !== tab.synced) await Host.setContent(id, text);
    tab.synced = text;
    tab.syncedDoc = state.doc;
  }
}

// Shows a document in the editor, leaving the one it showed as it is for when its tab is chosen again.
async function show(id: number, text?: string) {
  if (id === active || !byID.has(id)) return;
  let next = tabs.get(id);
  if (!next) tabs.set(id, next = { synced: '', scroll: 0 });
  const returning = next.state !== undefined;
  if (!next.state) {
    next.state = newState(next.synced = text ?? await Host.content(id));
    next.syncedDoc = next.state.doc;
  }
  const prev = tabs.get(active);
  if (prev) {
    prev.state = view.state;
    prev.scroll = view.scrollDOM.scrollTop;
  }
  active = id;
  setBaseDir(dirOf(doc()?.path ?? ''));
  view.setState(next.state);
  if (refreshLocale()) refreshWidgets(view);
  syncMode(view);
  view.requestMeasure({ read() {}, write: () => { view.scrollDOM.scrollTop = next.scroll; } });
  view.focus();
  void push();
  chrome(returning);
  total = undefined;
  updateMeta();
  if (pending) jump(pending);
}

// Where to go in a document: a line, or the heading of an anchor.
interface Jump { line?: number; anchor?: string }
let pending: Jump | undefined;
function jump({ line, anchor }: Jump) {
  pending = undefined;
  const target = anchor === undefined ? line : documentHeadings(view.state.doc).find((h) => slug(h.text) === slug(anchor))?.line;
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
const tabRows = new Map<number, HTMLElement>();
let shownActive = 0;
let shownDocs: Doc[] | undefined, shownLocale = '';

function revealActiveTab() {
  // One tab fits within the title bar at the desktop window's minimum width.
  if (tabRows.size < 2) return;
  const selected = tabRows.get(active);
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
function chrome(returning = false, deferOutline = false) {
  const d = doc();
  $('conflict').hidden = !d?.conflict;
  sidebar.setPath(d?.path ?? '', returning, deferOutline);
  const locale = document.documentElement.lang;
  if (shownDocs === docs && shownLocale === locale) {
    if (shownActive !== active) {
      tabRows.get(shownActive)?.classList.remove('on');
      tabRows.get(active)?.classList.add('on');
      revealActiveTab();
      shownActive = active;
    }
    return;
  }
  // Move existing rows to their new positions, keeping the element a drag started on.
  let changed = false;
  for (const [id, row] of tabRows) {
    if (byID.has(id)) continue;
    tabLayout.unobserve(row.firstElementChild!);
    row.remove();
    tabRows.delete(id);
    changed = true;
  }
  const closeTitle = t.closeTab();
  docs.forEach((d, i) => {
    let tab = tabRows.get(d.id);
    const existing = tab !== undefined;
    if (!tab) tabRows.set(d.id, tab = makeTab(d));
    const at = tabStrip.children[i] ?? null;
    if (at !== tab) {
      tabStrip.insertBefore(tab, at);
      changed = true;
    }
    const name = tabName(d);
    const title = d.path || name;
    if (tab.title !== title) tab.title = title;
    tab.classList.toggle('on', d.id === active);
    tab.classList.toggle('edited', d.edited);
    tab.classList.toggle('draft', !d.path);
    const label = tab.firstElementChild!;
    if (label.textContent !== name) {
      label.textContent = name;
      // ResizeObserver measures a new row. A rename may leave its size unchanged.
      if (existing) queueMicrotask(() => markClippedName(label));
    }
    const close = tab.lastElementChild as HTMLElement;
    if (close.title !== closeTitle) close.title = closeTitle;
  });
  if (changed || shownActive !== active) revealActiveTab();
  shownActive = active;
  shownDocs = docs;
  shownLocale = locale;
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

// Go hears of the tabs chosen in the order they were chosen: calls made at once could arrive either way round,
// and Go would then name a tab the user has already left.
let told: Promise<unknown> = Promise.resolve();
function activate(id: number) {
  void queued(async () => {
    await show(id);
    if (id === active) told = told.then(() => Host.activate(id)).catch(report);
  });
}
async function closeTab(id: number) {
  await push();
  await Host.closeTab(id);
}

// Go tells the tabs whenever they change. Its active tab is taken when it changes there, as on opening
// a file: between the user choosing a tab and Go hearing of it, Go still names the one before.
async function apply(st: TabState) {
  const before = doc()?.path;
  setDocs(st.tabs);
  for (const id of tabs.keys()) if (!byID.has(id)) tabs.delete(id);
  const follow = st.active !== goActive || !doc();
  goActive = st.active;
  if (follow && st.active !== active) return show(st.active, st.text ?? undefined);
  if (doc()?.path !== before) {
    setBaseDir(dirOf(doc()?.path ?? ''));
    refreshWidgets(view);
  }
  chrome();
}
// Another app changed a document's file, or the user gave up their changes for it.
function reload({ id, text }: Reloaded) {
  const tab = tabs.get(id), state = id === active ? view.state : tab?.state;
  // What was typed since Go last heard from the editor is on its way there, and wins over the file.
  if (!tab || !state || text === tab.synced || (state.doc !== tab.syncedDoc && state.sliceDoc() !== tab.synced)) return;
  tab.synced = text;
  if (id !== active) {
    tab.state = tab.syncedDoc = undefined;
    return;
  }
  // Go already has the new text. Keep the current cursor and undo history.
  applyingReload = true;
  try {
    updateDiskText(view, text);
    tab.state = view.state;
    tab.syncedDoc = tab.state.doc;
  } finally {
    applyingReload = false;
  }
}
$('conflict-revert').onclick = () => void Host.revert(active).catch(report);
$('conflict-keep').onclick = () => void Host.keepMine(active).catch(report);
$('new-tab').onclick = () => void Host.newTab();

// Leaving the window saves; coming back looks for what other apps changed meanwhile.
addEventListener('blur', () => void push().then(() => Host.flush()));
addEventListener('focus', () => void Host.check());

let metaTimer = 0, total: number | undefined;
let selectedWords: ReturnType<typeof countSelectionWords> | undefined;
const wordCounts = new WeakMap<Text, number>();
function updateMeta() {
  clearTimeout(metaTimer);
  sidebar.update();
  refreshTocs(view);
  const doc = view.state.doc;
  const done = (count: number) => {
    wordCounts.set(doc, count);
    total = count;
    showWords();
  };
  const cached = wordCounts.get(doc);
  if (cached !== undefined) return done(cached);
  if (doc.length < synchronousWordCountLimit) return done(countWords(doc.toString()));
  // Count complete lines in short tasks so the first frame and input don't wait on a full scan.
  showWords();
  const chunks = scanWordCount(doc, wordCounts);
  const scan = () => {
    const until = performance.now() + 4;
    do {
      const next = chunks.next();
      if (next.done) return done(next.value);
    } while (performance.now() < until);
    metaTimer = setTimeout(scan);
  };
  metaTimer = setTimeout(scan);
}
// The size of the document and how long it takes to read, or of what is selected.
function showWords() {
  const { doc, selection } = view.state, { from, to } = selection.main;
  selectedWords = total !== undefined && from !== to ? countSelectionWords(doc, from, to, selectedWords, wordCounts) : undefined;
  const label = total === undefined ? '' : selectedWords
    ? t.wordSelection(selectedWords.count, total)
    : t.wordStatus(total, Math.max(1, Math.round(total / 400)));
  const status = $('words');
  if (status.textContent !== label) status.textContent = label;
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
  async settings() {
    const { createPrefs } = await import('./prefs');
    (prefs ??= createPrefs(report)).open();
  },
  'focus-mode': () => Host.setSettings({ ...settings, focus: !settings.focus }),
  typewriter: () => Host.setSettings({ ...settings, typewriter: !settings.typewriter }),
  async 'quick-open'() {
    const root = sidebar.root();
    if (!root) return report(t.chooseOrSave());
    const [files, { createPalette }] = await Promise.all([
      Host.listFiles(root).catch((err) => { report(err); return []; }),
      import('./palette'),
    ]);
    (palette ??= createPalette((path) => void openAt(path).catch(report))).open(files);
  },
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
  palette?.refresh();
  prefs?.refreshLocale();
});

chrome(false, true);
view.focus();
// The outline, in-document tables of contents, and word count can follow the editor.
metaTimer = setTimeout(updateMeta);
finishStartup();

// What the smoke test drives.
Object.assign(globalThis, { __app: {
  view, actions, preparePrint, buildHTML, toFragment: async (html: string) => (await loadMarkdown()).toFragment(html),
  Host, activate, follow, id: () => active, settings,
  tabs: () => ({ names: docs.map(tabName), active: doc() && tabName(doc()!), edited: docs.filter((d) => d.edited).map(tabName) }),
  parsed: () => syntaxTree(view.state).length === view.state.doc.length,
} });
