import { startup } from './startup';
import { syntaxTree } from '@codemirror/language';
import { type ChangeDesc, type EditorState, Text } from '@codemirror/state';
import { onFileDrop, onLocaleChange } from 'mygo-runtime';
import { translateShell } from './i18n';
import { messages as t } from './locales';
import { gotoLine, refreshTocs, refreshWidgets } from './blocks';
import { commands, diskUpdate, imageAt, prepareEditor, syncMode, toggleSource } from './editor';
import { editHere, installEditorMenu } from './editor-menu';
import { sourceText } from './line-endings';
import { type Doc, events, Host, type Jump, type Reloaded, type TabState } from './mygo';
import type { createPalette } from './palette';
import { loadMarkdown } from './render';
import type { createPrefs } from './prefs';
import { applySettings, settings } from './settings';
import { prepareSidebar } from './sidebar';
import { countSelectionWords, countWords, currentDirectory, decodeLink, documentHeadings, headingIDs, imageFile, imagePath, parentDirectory, resizeTag, scanWordCount, setBaseDir, slug, synchronousWordCountLimit } from './util';

const $ = (id: string) => document.getElementById(id)!;
const isImage = (name: string) => /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico|heic|tiff)$/i.test(name);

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
interface Tab { state?: EditorState; synced: string; syncedDoc?: Text; revision: number; scroll: number; importing?: Promise<void> }
const tabs = new Map<number, Tab>();
let docs: Doc[] = [], active = 0;
const byID = new Map<number, Doc>();
function setDocs(next: Doc[]) {
  docs = next;
  byID.clear();
  for (const d of next) byID.set(d.id, d);
}
const doc = () => byID.get(active);
// Draft labels are stored in their original form for session compatibility.
const tabName = (d: Doc) => d.path ? d.name : t.untitled() + d.name.replace(/^未命名/, '');

// Native print and PDF both read the same #print element. Keep it intact
// from layout through the completion of the corresponding host call.
let printing = Promise.resolve();
function preparePrint(text: string, dir = currentDirectory(), send?: () => Promise<void>) {
  const run = async () => {
    await (await import('./export')).preparePrint(text, dir);
    await send?.();
  };
  return printing = printing.then(run, run);
}
const buildHTML = async (text: string, title: string, dir = currentDirectory()) => (await import('./export')).buildHTML(text, title, dir);

// Retain events that arrive while Go is returning the first document and preferences.
let finishStartup!: () => void;
const ready = new Promise<void>((resolve) => { finishStartup = resolve; });
// Tabs change one after another: a document's text may be fetched in between.
let queue: Promise<unknown> = ready;
const queued = (fn: () => Promise<void>) => { queue = queue.then(fn).catch(report); return queue; };
events.tabs.on((st) => void queued(() => apply(st)));
events.reload.on((change) => void queued(async () => reload(change)));
events.menu.on((action) => void ready.then(() => actions[action]?.()).catch(report));
events.settings.on((next) => void ready.then(() => {
  if (applySettings(next)) refreshWidgets(view);
  prefs?.refresh();
}).catch(report));

translateShell();
const mountSidebar = prepareSidebar({ open: (path, line) => void openAt(path, { line }).catch(report), report });
const mountEditor = prepareEditor({
  onChange(changes) {
    mapImageTargets(active, changes);
    if (!applyingReload) {
      dirty.add(active);
      clearTimeout(pushTimer);
      // A large document is sent once typing pauses; a small one right away.
      if (view.state.doc.length > 100_000) pushTimer = setTimeout(pushInBackground, 300);
      else pushInBackground();
    }
    clearTimeout(metaTimer);
    metaTimer = setTimeout(updateMeta, 400);
  },
  onImages: (files) => void insertImages(files, async (id, f) => Host.saveImage(id, f.name || 'image.png', await base64(f))),
  onSelect: () => showWords(),
  onLink: (url) => void follow(url).catch(report),
});
const initial = await startup.catch(report);
const text = initial?.session.text ?? '';
const customStyle = document.createElement('style');
function applyCSS(css: string) {
  if (customStyle.textContent === css) return;
  customStyle.textContent = css;
  if (!customStyle.isConnected) document.head.append(customStyle);
}
if (initial) {
  setDocs(initial.session.tabs);
  active = initial.session.active;
  setBaseDir(parentDirectory(doc()?.path ?? ''));
  applySettings(initial.settings);
  applyCSS(initial.css);
}
const { view, newState, refreshLocale } = mountEditor($('editor'), text);
if (active) tabs.set(active, { state: view.state, synced: text, syncedDoc: view.state.doc, revision: doc()!.revision, scroll: 0 });
const sidebar = mountSidebar(view);
let prefs: ReturnType<typeof createPrefs> | undefined;
let palette: ReturnType<typeof createPalette> | undefined;

// The documents in Go follow the editor. One call at a time, so that an older text never lands after a newer one.
const dirty = new Set<number>();
let pushTimer = 0, pushing: Promise<void> | undefined;
let applyingReload = false;
function pushInBackground() { void pushText().catch(report); }
function pushText(): Promise<void> {
  clearTimeout(pushTimer);
  if (pushing) return pushing.then(() => dirty.size ? pushText() : undefined);
  return pushing = drain().finally(() => { pushing = undefined; });
}

// Save and close must include images still being copied. Ordinary typing
// and the first save required by an untitled image never wait on the copy.
async function push(id?: number) {
  for (const [key, tab] of tabs) {
    if (id !== undefined && key !== id) continue;
    while (tab.importing) await tab.importing;
  }
  await pushText();
}
async function drain() {
  for (let id: number | undefined; (id = dirty.values().next().value) !== undefined;) {
    dirty.delete(id);
    const tab = tabs.get(id), state = id === active ? view.state : tab?.state;
    if (!tab || !state || state.doc === tab.syncedDoc) continue;
    const text = sourceText(state);
    if (text !== tab.synced) {
      try {
        tab.revision = await Host.setContent(id, text, tab.revision);
      } catch (err) {
        if (tabs.has(id)) dirty.add(id);
        throw err;
      }
    }
    tab.synced = text;
    tab.syncedDoc = state.doc;
  }
}

// Shows a document in the editor, leaving the one it showed as it is for when its tab is chosen again.
async function show(id: number, text?: string) {
  if (id === active || !byID.has(id)) return;
  let next = tabs.get(id);
  if (!next) tabs.set(id, next = { synced: '', revision: byID.get(id)!.revision, scroll: 0 });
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
  setBaseDir(parentDirectory(doc()?.path ?? ''));
  view.setState(next.state);
  if (refreshLocale()) refreshWidgets(view);
  syncMode(view);
  view.requestMeasure({ read() {}, write: () => { view.scrollDOM.scrollTop = next.scroll; } });
  view.focus();
  pushInBackground();
  chrome(returning);
  total = undefined;
  updateMeta();
}

// Jump only when the host activates the document that owns the destination.
function jump({ line, anchor }: Jump) {
  if (anchor) {
    const id = headingIDs(), name = slug(anchor) || 'heading', target = 'user-content-' + name;
    // Prefer a heading literally named "user-content-…". Rendered HTML
    // can also pass an ID that already includes the prefix.
    for (const h of documentHeadings(view.state.doc)) {
      const key = id(h.text);
      if (key === target) { line = h.line; break; }
      if (key === name) line = h.line;
    }
  }
  if (line && line > 0 && line <= view.state.doc.lines) gotoLine(view, line);
}

async function openAt(path: string, to?: Jump) {
  if (to?.line || to?.anchor) await Host.openAt(path, to);
  else await Host.openPath(path);
  await queue;
}

// Follows a link: to the web, to a heading of this document, or to another document.
async function follow(url: string) {
  if (url.startsWith('<') && url.endsWith('>')) url = url.slice(1, -1);
  if (/^(https?:|mailto:)/i.test(url)) return Host.openLink(url);
  const hash = url.indexOf('#');
  const file = imageFile(hash < 0 ? url : url.slice(0, hash));
  const anchor = hash < 0 ? undefined : decodeLink(url.slice(hash + 1));
  const destination = anchor === '' ? { line: 1 } : { anchor };
  if (!file) return jump(destination);
  if (!/\.(md|markdown|txt)$/i.test(file)) return;
  const dir = parentDirectory(doc()?.path ?? '');
  const absolute = /^(\/|[a-z]:[\\/])/i.test(file);
  if (!absolute && !dir) throw Error(t.saveBeforeLink());
  const path = absolute ? file : dir + (dir.endsWith('/') || dir.endsWith('\\') ? '' : '/') + file;
  await openAt(path, destination);
}

// The menu of an image, whose source, Markdown or an <img> tag, starts at a position.
async function imageMenu(pos: number) {
  const id = active, { state } = view, img = imageAt(state, pos);
  if (!img) return;
  const file = imageFile(img.src);
  const local = !/^(https?:|data:|\/\/)/i.test(img.src);
  const action = await Host.popup([
    { id: 'edit-here', label: t.editHere() },
    { id: '', label: t.imageZoom(), submenu: [25, 33, 50, 67, 80, 100].map((z) => ({ id: `zoom:${z}`, label: `${z}%`, checked: img.width === `${z}%` || (z === 100 && !img.width) })) },
    { id: '', label: '' },
    { id: 'copy', label: t.copyImage(), disabled: !local }, { id: 'copy-src', label: t.copyImageAddress() }, { id: 'reveal', label: t.showInFolder(), disabled: !local },
    { id: '', label: '' },
    { id: 'delete', label: t.deleteImage() },
  ]);
  if (active !== id || view.state.doc !== state.doc) return;
  if (action === 'edit-here') return editHere(view, img.from);
  const replace = (insert: string) => view.dispatch({ changes: { from: img.from, to: img.to, insert: Text.of(insert.split('\n')) } });
  if (action.startsWith('zoom:')) {
    const zoom = action.slice(5);
    if ('tag' in img) {
      const tag = resizeTag(img.tag, zoom);
      if (tag !== img.tag) replace(tag);
    } else if (zoom !== '100') {
      const attr = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      const title = img.title == null ? '' : ` title="${attr(img.title)}"`;
      replace(`<img src="${attr(img.src.replaceAll(' ', '%20'))}" alt="${attr(img.alt)}"${title} width="${zoom}%">`);
    }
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
    if (e.button === 1 || (e.button === 0 && !e.ctrlKey && (e.target as Element).className === 'close')) { e.preventDefault(); void closeTab(id).catch(report); }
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
async function selectTab(id: number) {
  await show(id);
  if (id === active) told = told.then(() => Host.activate(id)).catch(report);
}
function activate(id: number) {
  void queued(() => selectTab(id));
}
async function closeTab(id: number) {
  await push(id);
  await Host.closeTab(id);
}

// A metadata update can still name a previous tab. Only an explicit open
// (new text or a jump) or closing our tab selects a document from Go.
async function apply(st: TabState) {
  const before = doc()?.path;
  setDocs(st.tabs);
  for (const id of tabs.keys()) if (!byID.has(id)) tabs.delete(id);
  const follow = st.jump || st.text != null || !doc();
  if (follow && st.active !== active) {
    try {
      await show(st.active, st.text ?? undefined);
    } catch (err) {
      if (doc()) throw err;
      // The old tab was closed and a deferred file could not be read.
      // Keep the failed tab available to retry, but never edit a closed one.
      report(err);
      const fallback = docs.find(d => tabs.get(d.id)?.state);
      if (fallback) await selectTab(fallback.id);
      else await Host.newTab();
      return;
    }
    if (st.jump && active === st.active) jump(st.jump);
    return;
  }
  if (st.jump) jump(st.jump);
  if (doc()?.path !== before) {
    setBaseDir(parentDirectory(doc()?.path ?? ''));
    refreshWidgets(view);
  }
  chrome();
}
// Another app changed a document's file, or the user gave up their changes for it.
function reload({ id, text, revision }: Reloaded) {
  const tab = tabs.get(id), state = id === active ? view.state : tab?.state;
  const info = byID.get(id);
  if (info) info.revision = revision;
  if (!tab || revision <= tab.revision) return;
  // Unsynced input keeps its original revision, so Go will raise a conflict.
  if (state && state.doc !== tab.syncedDoc && sourceText(state) !== tab.synced) return;
  tab.revision = revision;
  if (!state || text === tab.synced) return;
  // Apply the same transaction to mounted and background tabs to keep
  // their selections, history and source mode. Go already has the text.
  const change = diskUpdate(state, text);
  applyingReload = true;
  try {
    if (id === active) view.dispatch(change);
    else mapImageTargets(id, change.changes);
    tab.state = id === active ? view.state : change.state;
    tab.synced = text;
    tab.syncedDoc = tab.state.doc;
  } finally {
    applyingReload = false;
  }
}
async function afterPush<T>(action: (id: number) => Promise<T>) {
  const id = active;
  await push(id);
  return action(id);
}
$('conflict-revert').onclick = () => void afterPush(Host.revert).catch(report);
$('conflict-keep').onclick = () => void afterPush(Host.keepMine).catch(report);
$('new-tab').onclick = () => void Host.newTab();

// Leaving the window saves; coming back looks for what other apps changed meanwhile.
addEventListener('blur', () => void pushText().then(() => Host.flush()).catch(report));
addEventListener('focus', () => {
  void pushText().then(() => Host.check()).catch(report);
  void Host.customCSS().then(applyCSS).catch(report);
});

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
const imageTargets = new Set<{ id: number; pos: number }>();
function mapImageTargets(id: number, changes: ChangeDesc) {
  for (const target of imageTargets) if (target.id === id) target.pos = changes.mapPos(target.pos, 1);
}
async function insertImages<T>(images: T[], store: (id: number, image: T) => Promise<string>, pos = view.state.selection.main.head) {
  const id = active, target = { id, pos }, selection = view.state.selection;
  const tab = tabs.get(id)!;
  imageTargets.add(target);
  const run = async () => {
    if (!byID.get(id)?.path) {
      await pushText();
      await Host.save(id);
    }
    const paths = await Promise.all(images.map((image) => store(id, image)));
    if (!tabs.has(id) || !tab.state) return;
    const insert = Text.of(paths.map((path) => `![](${imagePath(path)})`));
    const current = active === id ? view.state : tab.state;
    const spec = { changes: { from: target.pos, insert }, selection: current.selection === selection ? { anchor: target.pos + insert.length } : undefined };
    if (active === id) view.dispatch(spec);
    else {
      const change = tab.state.update(spec);
      mapImageTargets(id, change.changes);
      tab.state = change.state;
      dirty.add(id);
      await pushText();
    }
  };
  const job = tab.importing = tab.importing ? tab.importing.then(run, run) : run();
  try { await job; } catch (err) { report(err); }
  finally {
    if (tab.importing === job) tab.importing = undefined;
    imageTargets.delete(target);
  }
}
const base64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve((reader.result as string).split(',')[1]);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});
onFileDrop(({ paths, x, y }) => {
  for (const path of paths) if (/\.(md|markdown|txt)$/i.test(path)) Host.openPath(path).catch(report);
  const images = paths.filter(isImage);
  if (images.length) void insertImages(images, Host.importImage, view.posAtCoords({ x, y }) ?? undefined);
});

const step = (by: number) => queued(async () => {
  if (docs.length > 1) await selectTab(docs[(docs.findIndex((d) => d.id === active) + by + docs.length) % docs.length].id);
});

// An image import may finish after switching tabs or saving an untitled
// file. Read the text and its image directory from the same document.
async function exportSnapshot() {
  const id = active, tab = tabs.get(id)!;
  while (tab.importing) await tab.importing;
  const { name, path } = byID.get(id)!;
  const state = id === active ? view.state : tab.state!;
  return { id, name, text: state.doc.toString(), dir: parentDirectory(path) };
}

const actions: Record<string, () => unknown> = {
  // What the format and paragraph menus do to the text.
  ...Object.fromEntries(Object.entries(commands).map(([name, run]) => [name, () => { view.focus(); run(view); }])),
  async image() {
    const id = active, paths = await Host.pickImages();
    if (paths.length && active === id) await insertImages(paths, Host.importImage);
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
      Host.listFiles(root),
      import('./palette'),
    ]);
    if (root === sidebar.root()) (palette ??= createPalette((path) => void openAt(path).catch(report))).open(files);
  },
  search: () => sidebar.toggle('search'),
  async 'export-html'() {
    const { id, name, text, dir } = await exportSnapshot();
    await push(id);
    const path = await Host.saveHTML(id, await buildHTML(text, name.replace(/\.[^.]+$/, ''), dir));
    if (path) toast(t.exported(path.split(/[/\\]/).at(-1)!), () => void Host.reveal(path));
  },
  async 'clean-images'() {
    const id = active;
    await push(); // Other tabs may share this image directory.
    const n = await Host.cleanImages(id, '');
    toast(n ? t.imagesRemoved(n) : t.noUnusedImages());
  },
  'new-tab': () => Host.newTab(),
  open: () => Host.openDialog(),
  save: () => afterPush(Host.save),
  'save-as': () => afterPush(Host.saveAs),
  'close-tab': () => closeTab(active),
  'close-window': () => push().then(() => Host.closeWindow()),
  'next-tab': () => step(1),
  'prev-tab': () => step(-1),
  source: () => toggleSource(view),
  sidebar: () => sidebar.toggle(),
  files: () => sidebar.toggle('files'),
  outline: () => sidebar.toggle('outline'),
  async 'export-pdf'() {
    const { id, text, dir } = await exportSnapshot();
    return preparePrint(text, dir, async () => {
      await push(id);
      const path = await Host.exportPDF(id);
      if (path) toast(t.exported(path.split(/[/\\]/).at(-1)!), () => void Host.reveal(path));
    });
  },
  async print() {
    const { text, dir } = await exportSnapshot();
    return preparePrint(text, dir, Host.print);
  },
};

installEditorMenu(view, () => active, action => actions[action](), report);

// Links of rendered HTML open in the browser; the window never navigates away.
document.addEventListener('click', (e) => {
  const a = (e.target as Element).closest?.('a[href]');
  if (!a) return;
  e.preventDefault();
  // Only rendered fragment links received the sanitizer's ID prefix.
  void follow(a.getAttribute('href')!.replace(/^#user-content-/, '#')).catch(report);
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

// Native quit awaits push(). The smoke tests also drive the editor through this object.
Object.assign(globalThis, { __app: {
  view, actions, preparePrint, buildHTML, toFragment: async (html: string) => (await loadMarkdown()).toFragment(html),
  Host, activate, follow, push, id: () => active, settings,
  tabs: () => ({ names: docs.map(tabName), active: doc() && tabName(doc()!), edited: docs.filter((d) => d.edited).map(tabName) }),
  parsed: () => syntaxTree(view.state).length === view.state.doc.length,
} });
