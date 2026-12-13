//go:build smoke

package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"

	"github.com/rickyshin93/rockshin-md/internal/windowchrome"
)

var smokeWin *mygo.Window
var smokeDoc Doc
var smokeHost *Host
var smokeDir string

// The app runs for real, on the built frontend, with a copy of fixtures/ open.
func TestMain(m *testing.M) {
	// The original smoke assertions intentionally exercise the Chinese interface.
	if _, set := os.LookupEnv("MYGO_LOCALE"); !set {
		os.Setenv("MYGO_LOCALE", "zh-Hans")
	}
	root, _ := os.Getwd()
	smokeDir = filepath.Join(root, ".artifacts", "smoke")
	os.RemoveAll(smokeDir)
	if err := os.CopyFS(smokeDir, os.DirFS("fixtures")); err != nil {
		log.Fatal(err)
	}
	os.MkdirAll(filepath.Join(smokeDir, "userdata"), 0o755)
	os.MkdirAll(filepath.Join(smokeDir, "sub"), 0o755)
	os.WriteFile(filepath.Join(smokeDir, "other.md"), []byte("# Other\n"), 0o644)
	os.WriteFile(filepath.Join(smokeDir, "sub", "deep.md"), []byte("# Deep\n"), 0o644)
	mygo.SetFrontend(os.DirFS("dist"))
	mygo.App.SetPath(mygo.PathUserData, filepath.Join(smokeDir, "userdata"))
	host := configure()
	smokeHost = host
	mygo.App.WhenReady(func() {
		smokeWin = host.target()
		if err := host.open(smokeWin, filepath.Join(smokeDir, "complex.md")); err != nil {
			log.Fatal(err)
		}
		smokeDoc, _ = host.store.Open(filepath.Join(smokeDir, "complex.md"))
		smokeWin.Page().OnDidFinishLoad(func() { go func() { mygo.App.Exit(m.Run()) }() })
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

const smokeScript = `
const wait = async (what, fn) => { for (let i = 0; i < 400; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 25)); } throw Error('timed out: ' + what + ' | toast: ' + document.getElementById('toast').textContent + ' | ' + JSON.stringify(globalThis.__app?.tabs()) + ' | ' + JSON.stringify(globalThis.__app?.view.state.sliceDoc().slice(0, 40)) + globalThis.__app?.view.state.doc.length); };
const frame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r)));
const key = (el, key) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
const q = (s) => document.querySelectorAll(s);
await wait('app', () => globalThis.__app);
const app = globalThis.__app, { view, preparePrint } = app;
await wait('document', () => app.tabs().active === 'complex.md' && view.state.doc.length);
const text = view.state.sliceDoc(), out = { origin: location.origin }, homeId = app.id();
const scrollTo = async (needle) => { view.dispatch({ effects: view.constructor.scrollIntoView(text.indexOf(needle), { y: 'start' }) }); await frame(); await frame(); };

// Live preview: marks hidden, blocks rendered.
view.dispatch({ selection: { anchor: text.indexOf('这是一份') } });
await wait('heading', () => q('.cm-h1').length);
out.h1 = q('.cm-h1')[0].textContent;
if (out.h1.includes('#')) throw Error('heading mark shown: ' + out.h1);
if (q('.cm-content')[0].textContent.includes('**粗体**')) throw Error('emphasis marks shown');
const boldAt = text.indexOf('**粗体**');
for (const [anchor, shown] of [[boldAt + 2, true], [boldAt + 3, true], [text.indexOf('这是一份'), false]]) {
  view.dispatch({ selection: { anchor } });
  if (view.contentDOM.textContent.includes('**粗体**') !== shown) throw Error('emphasis marks did not follow the caret');
}
await scrollTo('## 代码');
await wait('editor code highlighting', () => q('.cm-content .tok-keyword').length);
await scrollTo('# 复杂文档验收');
// The sidebar: its button, the outline, and the file tree of the document's folder.
const rows = (pane) => [...q('#' + pane + ' .row')].map(r => r.textContent);
if (!document.getElementById('sidebar').hidden) document.getElementById('side-toggle').click();
document.getElementById('side-toggle').click();
q('#side-tabs [data-tab=outline]')[0].click();
await wait('outline', () => !document.getElementById('sidebar').hidden && rows('outline').length === 11);
q('#side-tabs [data-tab=files]')[0].click();
await wait('file tree', () => rows('files').filter(r => r !== 'deep.md').join() === 'assets,sub,userdata,complex.md,other.md');
if (rows('files').includes('deep.md')) [...q('#files .dir')].find(r => r.textContent === 'sub').click();
if (q('#files .current')[0]?.textContent !== 'complex.md') throw Error('the open document is not marked in the tree');
if (!rows('files').includes('deep.md')) [...q('#files .dir')].find(r => r.textContent === 'sub').click();
await wait('folder opens', () => rows('files').includes('deep.md'));

// Tabs: a file of the tree opens in one, each keeps its own text, and closing one saves it.
const press = (el) => el.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
[...q('#files .file')].find(r => r.textContent === 'other.md').click();
await wait('a tab opens', () => app.tabs().active === 'other.md' && view.state.sliceDoc() === '# Other\n');
if (app.tabs().names.join() !== '未命名,complex.md,other.md') throw Error('tabs: ' + app.tabs().names);
view.dispatch({ changes: { from: view.state.doc.length, insert: 'typed' } });
// The dot of an unsaved tab shows until the document is saved, which losing the focus does at once.
for (let i = 0; await app.Host.content(app.id()) !== '# Other\ntyped'; i++) {
  if (i > 200) throw Error('the edit never reached Go');
  await new Promise(r => setTimeout(r, 25));
}
out.editedDot = q('.tab.edited .name')[0]?.textContent === 'other.md';
const pressed = q('.tab')[1];
press(pressed);
await wait('back to the first document', () => app.tabs().active === 'complex.md' && view.state.sliceDoc() === text);
if (q('.tab')[1] !== pressed) throw Error('the tab pressed was replaced: a drag that starts with this press has nothing to drag');
await app.Host.openPath(q('.tab')[2].title);
await wait('reopen the existing file without a jump', () => app.tabs().active === 'other.md' && view.state.sliceDoc() === '# Other\ntyped');
await app.actions['next-tab']();
await app.actions['next-tab']();
await wait('two tab steps', () => app.tabs().active === 'complex.md');
// Document HTML can't take the place of the app's own elements.
document.getElementById('editor').append(Object.assign(document.createElement('div'), { id: 'probe-host' }));
document.getElementById('probe-host').append(await globalThis.__app.toFragment('<p id="toast" name="palette">x</p><a href="#toast">y</a>'));
if (document.getElementById('probe-host').querySelector('#toast, [name=palette]') || !document.getElementById('probe-host').querySelector('a').getAttribute('href').startsWith('#user-content-')) throw Error('ids of document HTML: ' + document.getElementById('probe-host').innerHTML);
document.getElementById('probe-host').remove();
press(q('.tab')[2]);
await wait('the edit is still there', () => view.state.sliceDoc() === '# Other\ntyped');
press(q('.tab')[2].querySelector('.close'));
await wait('the tab closes', () => app.tabs().names.join() === '未命名,complex.md' && app.tabs().active === 'complex.md' && view.state.sliceDoc() === text);
await app.Host.moveTab(app.id(), 0);
await wait('the tab moves', () => [...q('.tab .name')].map(n => n.textContent).join() === 'complex.md,未命名');

// The format and paragraph menus, on a document of its own.
const doc = () => view.state.sliceDoc(), select = (a, b = a) => view.dispatch({ selection: { anchor: a, head: b } });
await app.Host.newTab();
await wait('a new tab', () => app.tabs().active === '未命名 2');
// Drive the editor's real event handlers without opening a blocking system menu.
const secondaryDown = el => el.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true, cancelable: true }));
const popup = app.Host.popup;
try {
  app.Host.popup = async entries => entries.some(e => e.submenu?.some(s => s.id === 'task')) ? 'task' : '';
  const line = view.contentDOM.querySelector('.cm-line'), rect = line.getBoundingClientRect();
  secondaryDown(line);
  line.dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true, clientX: rect.left + 2, clientY: rect.top + 5 }));
  await wait('right click on an empty line', () => doc() === '- [ ] ' && view.state.selection.main.head === 6);
} finally {
  app.Host.popup = popup;
}
view.dispatch({ changes: { from: 0, to: view.state.doc.length } });
view.dispatch({ changes: { from: 0, insert: 'Title\nitem a\nitem b' } });
select(0); app.actions.h2();
select(doc().indexOf('Title'), doc().indexOf('Title') + 5); app.actions.bold();
select(doc().indexOf('item a'), doc().length); app.actions.ul();
if (doc() !== '## **Title**\n- item a\n- item b') throw Error('format: ' + JSON.stringify(doc()));
await wait('bold heading', () => q('.cm-h2 .cm-strong').length);
const strongHeading = q('.cm-h2 .cm-strong')[0];
if (Number(getComputedStyle(strongHeading).fontWeight) <= Number(getComputedStyle(strongHeading.closest('.cm-h2')).fontWeight)) throw Error('bold text has the same weight as its heading');
select(doc().indexOf('item a'), doc().length); app.actions.ol();
if (!doc().endsWith('\n1. item a\n2. item b')) throw Error('ordered list: ' + JSON.stringify(doc()));
select(doc().indexOf('item a'), doc().length); app.actions.ol();
select(0); app.actions.paragraph();
if (doc() !== '**Title**\nitem a\nitem b') throw Error('back to plain text: ' + JSON.stringify(doc()));
select(doc().length); app.actions.table();
await wait('an inserted table', () => q('.cm-block-table td').length === 2 && doc().endsWith('item b\n\n| 列 1 | 列 2 |\n| --- | --- |\n|  |  |\n'));
const beforeMenu = doc();
secondaryDown(q('.cm-table-tools [data-action=addRow]')[0]);
if (doc() !== beforeMenu) throw Error('right click added a row');
app.actions.find();
await wait('find and replace', () => q('.cm-search [name=replace]')[0]?.placeholder === '替换为');
key(q('.cm-search [name=search]')[0], 'Escape');
select(0, 9);
if (!/^已选 1 \/ /.test(document.getElementById('words').textContent)) throw Error('selection count: ' + document.getElementById('words').textContent);
view.dispatch({ changes: { from: 0, to: doc().length } });
await app.actions['close-tab']();
await wait('the scratch tab closes', () => app.tabs().names.join() === 'complex.md,未命名');
const home = () => app.activate(homeId);
home();
await wait('home', () => app.tabs().active === 'complex.md');
if (!/字 · 约 \d+ 分钟$/.test(document.getElementById('words').textContent)) throw Error('word count: ' + document.getElementById('words').textContent);

// Links: to a heading of the document, and to another document's.
await app.follow('#%E8%A1%A8%E6%A0%BC');
if (view.state.selection.main.head !== text.indexOf('## 表格')) throw Error('anchor link: ' + view.state.selection.main.head);
view.dispatch({ selection: { anchor: 0 } });
await app.follow('#user-content-' + encodeURIComponent('表格'));
if (view.state.selection.main.head !== text.indexOf('## 表格')) throw Error('anchor link of rendered HTML: ' + view.state.selection.main.head);
await app.follow('sub/deep.md#deep');
await wait('a link to another document', () => app.tabs().active === 'deep.md' && doc() === '# Deep\n');
await app.actions['close-tab']();
home();
await wait('home', () => app.tabs().active === 'complex.md');

// Search in the folder, and opening by name.
app.actions.search();
const box = document.getElementById('search-input');
box.value = 'deep';
key(box, 'Enter');
await wait('search results', () => q('#search-results .hit').length === 1 && q('#search-results .hit-file')[0].textContent === 'sub/deep.md');
q('#search-results .hit')[0].click();
await wait('a search result opens', () => app.tabs().active === 'deep.md');
await app.actions['close-tab']();
home();
await wait('home', () => app.tabs().active === 'complex.md');
await app.actions['quick-open']();
const pal = document.getElementById('palette-input');
await wait('the list of files', () => q('#palette-list div').length === 3);
const firstChoice = q('#palette-list div')[0], secondChoice = q('#palette-list div')[1];
key(pal, 'ArrowDown');
if (q('#palette-list .on')[0] !== secondChoice) throw Error('quick open rebuilt its rows while moving down');
key(pal, 'ArrowUp');
if (q('#palette-list .on')[0] !== firstChoice) throw Error('quick open rebuilt its rows while moving up');
pal.value = 'oth';
pal.dispatchEvent(new Event('input'));
if (q('#palette-list div').length !== 1) throw Error('quick open: ' + q('#palette-list')[0].textContent);
key(pal, 'Enter');
await wait('quick open', () => app.tabs().active === 'other.md' && document.getElementById('palette').hidden);

// The file tree makes and renames files; an open document follows its file's new name.
const dir = app.settings && text && (await app.Host.session()).tabs.find(t => t.name === 'other.md').path.replace(/\/other\.md$/, '');
const made = await app.Host.createFile(dir);
if (!made.endsWith('/未命名.md')) throw Error('new file: ' + made);
if (!(await app.Host.renamePath(made, 'notes')).endsWith('/notes.md')) throw Error('rename');
await app.Host.renamePath(dir + '/other.md', 'renamed-other');
await wait('the tab follows the rename', () => app.tabs().active === 'renamed-other.md');
await app.Host.renamePath(dir + '/renamed-other.md', 'other.md');
await wait('and back', () => app.tabs().active === 'other.md');
await app.actions['close-tab']();
home();
await wait('home', () => app.tabs().active === 'complex.md' && doc() === text);

// Preferences reach the page.
// Focus mode only highlights rendered lines, so put the selection in view before checking it.
view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true });
await frame();
const defaults = { ...app.settings };
await app.Host.setSettings({ ...defaults, fontSize: 18, lineWidth: 700, theme: 'paper', focus: true, spellcheck: true });
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
await wait('settings', () => css('--fs') === '18px' && css('--measure') === '700px' && css('--bg') === '#f8f4ea'
  && view.contentDOM.getAttribute('spellcheck') === 'true' && view.dom.classList.contains('cm-focus-mode') && q('.cm-active').length);
await app.Host.setSettings(defaults);
await wait('settings back', () => css('--fs') === '16px' && !view.dom.classList.contains('cm-focus-mode') && css('--bg') === '#fff');

// An image written as HTML shows at its size.
await scrollTo('## 图片');
await wait('a resized image', () => [...q('img.cm-img')].some(i => i.style.width === '30%' && i.naturalWidth === 480));

// A web page in one file.
const html = await app.buildHTML(text, '标题 <1>');
out.html = { bytes: html.length, title: html.includes('<title>标题 &#60;1&#62;</title>'), images: (html.match(/src="data:image\/png;base64,/g) || []).length, svgs: (html.match(/<svg/g) || []).length, katex: html.includes('class="katex"'), css: html.includes('.prose'), local: html.includes('img://') };
if (!out.html.title || out.html.images < 4 || out.html.svgs < 4 || !out.html.katex || !out.html.css || out.html.local) throw Error('html export: ' + JSON.stringify(out.html));
if (html.includes('cdn.jsdelivr.net/npm/katex') || !html.includes('base64,d09GMg') || !html.includes('@font-face')) throw Error('missing offline math fonts');
const diagramFence = String.fromCharCode(96).repeat(3);
const tick = String.fromCharCode(96);
const checkHTML = await app.buildHTML('# A\n\n# A\n\n[second](#a-1)\n\n' + tick + '[toc]' + tick + '\n\n[toc]', 'Test');
const exported = new DOMParser().parseFromString(checkHTML, 'text/html');
if (exported.querySelector('code')?.textContent !== '[toc]' || exported.querySelectorAll('nav a').length !== 2 ||
    [...exported.querySelectorAll('a')].some(a => !exported.getElementById(a.getAttribute('href').slice(1)))) throw Error('broken exported anchors or literal TOC');
const markers = await app.buildHTML('# Use $x$\n\n- [x] done\n\n- [ ] open\n\n- \\[x] literal\n\n\\[toc]', 'Markers');
const markerDoc = new DOMParser().parseFromString(markers, 'text/html');
if (!markerDoc.getElementById('user-content-use-x') || markerDoc.querySelectorAll('li.task .box').length !== 2 ||
    markerDoc.querySelector('nav.toc') || !markerDoc.body.textContent.includes('[x] literal')) throw Error('formula anchor or escaped marker');
const anchorHTML = await app.buildHTML('[toc]\n\n# Hello World\n\n# !!!\n\n# ###\n\n[title](#Hello%20World) [punct](#!!!) [top](#)', 'Anchors');
const anchors = new DOMParser().parseFromString(anchorHTML, 'text/html');
if (anchors.querySelectorAll('nav a').length !== 2 || [...anchors.querySelectorAll('p a')].map(a => a.getAttribute('href')).join() !== '#user-content-hello-world,#user-content-heading,#') throw Error('normalized fragment targets');
const diagram = await app.buildHTML(diagramFence + 'Mermaid\nflowchart TD\nA["$$x^2$$"]\n' + diagramFence, 'Diagram with math');
if (!diagram.includes('<svg') || !diagram.includes('<math')) throw Error('Mermaid math did not render');
const mathFonts = [...document.fonts].filter(f => f.family.includes('KaTeX'));
if (!mathFonts.length) throw Error('KaTeX font faces are missing');
await Promise.all(mathFonts.map(f => f.load()));

document.getElementById('side-toggle').click();
if (!document.getElementById('sidebar').hidden) throw Error('the sidebar did not hide');

// The table of contents lists the headings, follows them, and jumps to them.
const tocSize = () => q('.cm-block-toc a').length;
await scrollTo('已完成的任务');
await wait('task checkbox', () => q('.cm-task').length);
const beforeTaskMenu = doc();
secondaryDown(q('.cm-task')[0]);
if (doc() !== beforeTaskMenu) throw Error('right click toggled a task');
await scrollTo('这是一份');
await wait('toc', () => tocSize() === 11);
view.dispatch({ changes: { from: view.state.doc.length, insert: '\n\n## 新标题\n' } });
await wait('toc follows headings', () => tocSize() === 12);
view.dispatch({ changes: { from: text.length, to: view.state.doc.length } });
[...q('.cm-block-toc a')].find(a => a.textContent === '图片').click();
if (view.state.selection.main.head !== text.indexOf('## 图片')) throw Error('toc jump: ' + view.state.selection.main.head);
view.dispatch({ selection: { anchor: text.indexOf('这是一份') } });
await scrollTo('## 表格');
await wait('table', () => q('.cm-block-table table').length);
await wait('local image', () => [...q('img.cm-img')].some(i => i.naturalWidth === 480));
await scrollTo('## Mermaid');
await wait('mermaid', () => q('.cm-block-mermaid svg').length >= 2);
out.mermaidErrors = q('.cm-block-error').length;
if (out.mermaidErrors) throw Error('mermaid: ' + q('.cm-block-error')[0].textContent);

// HTML closed blocks later is one piece; math and footnotes are typeset.
await scrollTo('## HTML');
await wait('details', () => [...q('.cm-block-html details')].some(d => d.textContent.includes('列表也在里面')));
await scrollTo('## 公式与脚注');
await wait('math', () => q('.cm-block-math .katex').length === 1 && q('.cm-math .katex').length === 1);
out.footnotes = q('.cm-fn').length;
if (out.footnotes !== 2) throw Error('footnote references: ' + out.footnotes);

// A table is edited in place, and the arrow keys walk into and out of it.
const fence = String.fromCharCode(96).repeat(3) + 'mermaid';
await scrollTo('## 表格');
await wait('table', () => q('.cm-block-table table').length);
const table = q('.cm-block-table')[0], cell = table.querySelector('td'), tableFrom = view.posAtDOM(table);
cell.focus();
if (cell.textContent !== 'Mermaid') throw Error('cell source: ' + cell.textContent);
cell.textContent = 'Mermaid 图';
cell.dispatchEvent(new InputEvent('input', { bubbles: true }));
await frame();
if (!view.state.sliceDoc().includes('| Mermaid 图 | ✅ |')) throw Error('the cell was not written to the document');
if (q('.cm-block-table')[0] !== table || document.activeElement !== cell) throw Error('the table was rebuilt under the cursor');
key(cell, 'ArrowUp');
if (document.activeElement.tagName !== 'TH') throw Error('ArrowUp in a table');
key(document.activeElement, 'ArrowUp');
if (document.activeElement !== view.contentDOM || view.state.selection.main.head !== tableFrom - 1) throw Error('leaving a table: ' + view.state.selection.main.head + ' ' + tableFrom);
key(view.contentDOM, 'ArrowDown');
if (document.activeElement.tagName !== 'TH') throw Error('ArrowDown into a table: ' + document.activeElement.tagName);
key(document.activeElement, 'Tab'); key(document.activeElement, 'Tab'); key(document.activeElement, 'Tab');
if (document.activeElement.textContent !== 'Mermaid 图') throw Error('Tab in a table: ' + document.activeElement.textContent);
view.focus();
view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: text.indexOf(fence) - 1 } });
await frame();
key(view.contentDOM, 'ArrowDown');
await frame();
if (view.state.selection.main.head !== text.indexOf(fence) || ![...q('.cm-cb')].some(l => l.textContent.includes('flowchart'))) throw Error('ArrowDown into a diagram');

// Performance on a large document.
const big = Array.from({ length: 300 }, (_, i) => text.replace('# 复杂文档验收', '# ' + i)).join('\n\n');
out.bigLines = big.split('\n').length; out.bigChars = big.length;
let t = performance.now();
view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: big } });
view.dom.offsetHeight;
out.openBigMs = performance.now() - t;
await wait('whole document parsed', globalThis.__app.parsed);
out.parseBigMs = performance.now() - t;
const mid = big.indexOf('最后一段', big.length / 2) + 2;
view.dispatch({ selection: { anchor: mid }, effects: view.constructor.scrollIntoView(mid, { y: 'center' }) });
await frame(); await frame();
t = performance.now();
for (let i = 0; i < 100; i++) { view.dispatch({ changes: { from: mid + i, insert: 'x' }, selection: { anchor: mid + i + 1 } }); view.dom.offsetHeight; }
out.typeMs = (performance.now() - t) / 100;
globalThis.__app.actions.source();
t = performance.now();
for (let i = 0; i < 100; i++) { view.dispatch({ changes: { from: mid + i, insert: 'x' }, selection: { anchor: mid + i + 1 } }); view.dom.offsetHeight; }
out.typeSourceMs = (performance.now() - t) / 100;
globalThis.__app.actions.source();
t = performance.now();
for (let i = 0; i < 100; i++) { view.dispatch({ selection: { anchor: mid - 2000 + i * 40 } }); view.dom.offsetHeight; }
out.cursorMs = (performance.now() - t) / 100;
t = performance.now();
view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.length, { y: 'end' }) });
await frame();
out.jumpToEndMs = performance.now() - t;
out.domLines = q('.cm-line').length;

// A pasted image lands next to the document.
out.image = await app.Host.saveImage(app.id(), '粘贴 1.png', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');

// Back to the fixture, with an edit that must reach Go, laid out for print.
view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text + '\n同步到 Go。\n' }, selection: { anchor: 0 } });
await frame();
t = performance.now();
await preparePrint(text);
out.preparePrintMs = performance.now() - t;
const print = document.getElementById('print');
out.print = { svgs: print.querySelectorAll('.mermaid svg').length, tables: print.querySelectorAll('table').length, tokens: print.querySelectorAll('pre [class^=tok-]').length, images: [...print.querySelectorAll('img')].filter(i => i.naturalWidth).length, tasks: print.querySelectorAll('.box').length, math: print.querySelectorAll('.katex').length, footnotes: print.querySelectorAll('.footnotes li').length, details: print.querySelectorAll('details li').length, toc: print.querySelectorAll('.toc a').length,
  links: [...print.querySelectorAll('.footnote-ref a, .toc a')].filter(a => print.querySelector('#' + CSS.escape(a.getAttribute('href').slice(1)))).length };
return out;
`

func TestSmoke(t *testing.T) {
	page := smokeWin.Page()
	out, err := mygo.EvalAs[map[string]any](page, smokeScript)
	if err != nil {
		state, _ := mygo.EvalAs[map[string]any](page, `const app = globalThis.__app, view = app?.view, css = getComputedStyle(document.documentElement); return {settings: app?.settings, bg: css.getPropertyValue('--bg').trim(), spellcheck: view?.contentDOM.getAttribute('spellcheck'), classes: view?.dom.className, activeLines: document.querySelectorAll('.cm-active').length, selection: view?.state.selection.main.head, viewport: view?.viewport};`)
		t.Fatalf("%v\nEditor: %+v", err, state)
	}
	// What it looks like, for a person to judge.
	for i, needle := range []string{"# 复杂文档验收", "## 代码", "## 表格", "```mermaid", "## HTML", "<details>"} {
		page.Eval(fmt.Sprintf(`const {view} = globalThis.__app, pos = view.state.sliceDoc().indexOf(%q);
view.dispatch({ selection: { anchor: view.state.doc.length }, effects: view.constructor.scrollIntoView(pos, { y: 'start' }) });
await new Promise(r => setTimeout(r, 700));`, needle))
		if png, err := smokeWin.CapturePage(); err == nil {
			os.WriteFile(filepath.Join(smokeDir, fmt.Sprintf("window-%d.png", i+1)), png, 0o644)
		}
	}
	report, _ := json.MarshalIndent(out, "", "  ")
	t.Logf("%s", report)
	os.WriteFile(filepath.Join(smokeDir, "report.json"), report, 0o644)
	if out["origin"] != "mygo://localhost" {
		t.Errorf("origin %v", out["origin"])
	}
	print := out["print"].(map[string]any)
	for key, min := range map[string]float64{"svgs": 4, "tables": 1, "tokens": 20, "images": 3, "tasks": 3, "math": 2, "footnotes": 2, "details": 1, "toc": 11, "links": 13} {
		if got := print[key].(float64); got < min {
			t.Errorf("print %s: got %v, want at least %v", key, got, min)
		}
	}
	// A frame is 16 ms: typing and moving the cursor in 20k lines must fit well inside one.
	for _, key := range []string{"typeMs", "cursorMs"} {
		if got := out[key].(float64); got > 8 {
			t.Errorf("%s: %.2f ms per step", key, got)
		}
	}

	image, _ := out["image"].(string)
	if _, err := os.Stat(filepath.Join(smokeDir, image)); err != nil || !strings.HasPrefix(image, "assets/粘贴-1-") {
		t.Errorf("pasted image %q: %v", image, err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for text := ""; !strings.HasSuffix(text, "\n同步到 Go。\n"); text, _ = smokeHost.store.Text(smokeDoc.ID) {
		if time.Now().After(deadline) {
			t.Fatal("the edit never reached the document in Go")
		}
		time.Sleep(20 * time.Millisecond)
	}
	// It is saved a moment later, the closed tab was saved as it closed, and the session knows the tabs.
	time.Sleep(autosaveDelay + 500*time.Millisecond)
	if saved, _ := os.ReadFile(smokeDoc.Path); !strings.HasSuffix(string(saved), "\n同步到 Go。\n") {
		t.Error("the document was not saved by itself")
	}
	if other, _ := os.ReadFile(filepath.Join(smokeDir, "other.md")); string(other) != "# Other\ntyped" {
		t.Errorf("the closed tab's file: %q", other)
	}
	if s := readSession(smokeHost.sessionFile); len(s.Windows) != 1 || len(s.Windows[0].Tabs) != 1 || s.Windows[0].Tabs[0].Path != smokeDoc.Path {
		t.Errorf("session %+v", s)
	}

	pdf := filepath.Join(smokeDir, "complex.pdf")
	if err := writePDF(smokeWin, pdf); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(pdf)
	if !bytes.HasPrefix(data, []byte("%PDF")) || len(data) < 50_000 {
		t.Fatalf("pdf: %d bytes", len(data))
	}
	fmt.Println("pdf:", pdf, len(data), "bytes")

	page.Eval(`globalThis.__app.Host.openPath(` + fmt.Sprintf("%q", filepath.Join(smokeDir, "other.md")) + `); await new Promise(r => setTimeout(r, 300)); globalThis.__app.activate(` + fmt.Sprint(smokeDoc.ID) + `);
document.getElementById('side-toggle').click(); document.querySelector('#side-tabs [data-tab=files]').click(); await new Promise(r => setTimeout(r, 600));`)
	if png, err := smokeWin.CapturePage(); err == nil {
		os.WriteFile(filepath.Join(smokeDir, "window-sidebar.png"), png, 0o644)
	}
	page.Eval(`document.getElementById('side-toggle').click()`)

	shot := func(name, js string) {
		page.Eval(js + "; await new Promise(r => setTimeout(r, 500));")
		if png, err := smokeWin.CapturePage(); err == nil {
			os.WriteFile(filepath.Join(smokeDir, name), png, 0o644)
		}
	}
	shot("window-prefs.png", `await globalThis.__app.actions.settings()`)
	shot("window-palette.png", `document.getElementById('prefs').close(); await globalThis.__app.actions['quick-open'](); const i = document.getElementById('palette-input'); i.value = 'md'; i.dispatchEvent(new Event('input'))`)
	shot("window-paper.png", `document.getElementById('palette-input').blur(); await globalThis.__app.Host.setSettings({ ...globalThis.__app.settings, theme: 'paper', focus: true }); globalThis.__app.view.dispatch({ selection: { anchor: 60 }, effects: globalThis.__app.view.constructor.scrollIntoView(0) })`)
	page.Eval(`await globalThis.__app.Host.setSettings({ ...globalThis.__app.settings, theme: 'default', focus: false })`)

	// The window buttons and the sidebar button are on one line, with room between them.
	if runtime.GOOS == "darwin" {
		box := make(chan [4]float64, 1)
		mygo.RunOnMain(func() {
			l, t, r, b := windowchrome.TrafficLights(smokeWin.NativeHandle())
			box <- [4]float64{l, t, r, b}
		})
		lights := <-box
		icon, _ := mygo.EvalAs[[]float64](page, `const r = document.getElementById('side-toggle').getBoundingClientRect(); return [r.left, (r.top + r.bottom) / 2, document.getElementById('titlebar').offsetHeight]`)
		t.Logf("window buttons %v, sidebar button left %v middle %v, bar %v", lights, icon[0], icon[1], icon[2])
		if middle := (lights[1] + lights[3]) / 2; math.Abs(middle-icon[1]) > 1 || math.Abs(middle-icon[2]/2) > 1 {
			t.Errorf("the window buttons are centered at %v, the sidebar button at %v, the bar at %v", middle, icon[1], icon[2]/2)
		}
		if gap := icon[0] - lights[2]; gap < 14 || gap > 24 {
			t.Errorf("%v px between the window buttons and the sidebar button", gap)
		}
		if lights[0] < 12 {
			t.Errorf("the window buttons are %v px from the window's edge", lights[0])
		}
	}

	// Zooming the window, as a double click on the bar of tabs does, lays the page out at the sizes in between.
	page.Eval(`globalThis.__sizes = new Set(); addEventListener('resize', () => globalThis.__sizes.add(innerWidth))`)
	smokeWin.Maximize()
	time.Sleep(1200 * time.Millisecond)
	if sizes, _ := mygo.EvalAs[float64](page, `globalThis.__sizes.size`); runtime.GOOS == "darwin" && sizes < 8 {
		t.Errorf("the page saw %v sizes while the window zoomed: it is stretched, then jumps", sizes)
	}
	smokeWin.Unmaximize()
	time.Sleep(800 * time.Millisecond)

	mygo.Theme.SetSource(mygo.ThemeDark)
	time.Sleep(600 * time.Millisecond)
	if png, err := smokeWin.CapturePage(); err == nil {
		os.WriteFile(filepath.Join(smokeDir, "window-dark.png"), png, 0o644)
	}
}

func TestSmokeTabOverflow(t *testing.T) {
	page := smokeWin.Page()
	longName := "Quarterly planning notes and follow-up items.md"
	longPath := filepath.Join(t.TempDir(), longName)
	if err := os.WriteFile(longPath, []byte("# Planning notes\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mygo.Theme.SetSource(mygo.ThemeLight)
	height := smokeWin.Bounds().Height
	smokeWin.SetSize(760, height)
	if _, err := page.Eval(fmt.Sprintf("const longPath = %q, longName = %q;\n", longPath, longName) + `
const wait = async (what, condition) => {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await new Promise(r => setTimeout(r, 25));
  }
  throw Error(what);
};
await wait('app', () => globalThis.__app);
const app = globalThis.__app, strip = document.getElementById('tabs');
const newTab = document.getElementById('new-tab');
const addTabs = async (count) => {
  while (strip.children.length < count) {
    const before = strip.children.length;
    newTab.click();
    await wait('new tab is active', () => strip.children.length > before && strip.lastElementChild.matches('.on'));
  }
};
await wait('window reached 760 px', () => innerWidth === 760);
await app.Host.openPath(longPath);
await wait('long filename opens', () => app.tabs().active === longName);
await addTabs(4);
if (strip.scrollWidth !== strip.clientWidth || strip.lastElementChild.offsetWidth >= 180) throw Error('tabs should shrink before overflowing');
await addTabs(14);
const fileTab = [...strip.children].find(tab => tab.textContent === longName);
const filename = fileTab.querySelector('.name');
if (fileTab.matches('.draft') || !strip.lastElementChild.matches('.draft')) throw Error('file and draft tabs should use distinct icons');
await wait('long title fades when clipped', () => filename.scrollWidth > filename.clientWidth && getComputedStyle(filename).maskImage.includes('linear-gradient'));
if (getComputedStyle(strip.lastElementChild.querySelector('.name')).maskImage !== 'none') throw Error('a short title should remain fully visible');
const inactivePair = strip.querySelector('.tab:not(.on, :hover):has(+ .tab:not(.on, :hover))');
if (!inactivePair || getComputedStyle(inactivePair, '::after').content === 'none') throw Error('inactive tabs should have separators');
if (getComputedStyle(inactivePair.querySelector('.close')).display !== 'none' || getComputedStyle(strip.lastElementChild.querySelector('.close')).display === 'none') throw Error('the close control should be visible on the active tab');
const lastTabVisible = () => strip.lastElementChild.getBoundingClientRect().right <= strip.getBoundingClientRect().right + 1;
const button = newTab.getBoundingClientRect();
if (strip.scrollWidth <= strip.clientWidth || !lastTabVisible()) throw Error('opening tabs should overflow and reveal the latest tab');
if (innerWidth - button.right < 95 || !newTab.contains(document.elementFromPoint(button.x + button.width / 2, button.y + button.height / 2))) throw Error('overflow should leave room for the new-tab button and window drag area');
const wheel = (deltaY) => strip.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }));
wheel(-strip.scrollWidth);
if (strip.scrollLeft > 1) throw Error('the mouse wheel should scroll left to the first tab');
app.view.dispatch({ changes: { from: 0, insert: 'Tab overflow smoke test' } });
await wait('tab becomes edited', () => strip.lastElementChild.matches('.edited'));
if (strip.scrollLeft > 1) throw Error('editing snapped the strip back to the active tab');
wheel(strip.scrollWidth);
if (!lastTabVisible()) throw Error('the mouse wheel should scroll right to the last tab');
app.activate(Number(strip.firstElementChild.dataset.id));
await wait('switching to the first tab reveals it', () => strip.firstElementChild.matches('.on') && strip.scrollLeft <= 1);
app.activate(Number(strip.lastElementChild.dataset.id));
await wait('switching to the last tab reveals it', () => strip.lastElementChild.matches('.on') && lastTabVisible());
await addTabs(15);
await app.Host.moveTab(Number(fileTab.dataset.id), strip.children.length - 3);
await wait('long filename is near the active tab', () => strip.lastElementChild.previousElementSibling.previousElementSibling.textContent === longName && lastTabVisible());
`); err != nil {
		t.Fatal(err)
	}
	if png, err := smokeWin.CapturePage(); err == nil {
		os.WriteFile(filepath.Join(smokeDir, "window-tab-detail.png"), png, 0o644)
	}
	smokeWin.SetSize(480, height)
	if _, err := page.Eval(`
const app = globalThis.__app, strip = document.getElementById('tabs');
await app.Host.setSettings({ ...app.settings, theme: 'graphite' });
const rightOverhang = () => strip.lastElementChild.getBoundingClientRect().right - strip.getBoundingClientRect().right;
for (let i = 0; i < 200; i++) {
  if (innerWidth === 480 && document.documentElement.dataset.theme === 'graphite' && rightOverhang() <= 1) return;
  await new Promise(r => setTimeout(r, 25));
}
throw Error('narrowing the window should reveal the active tab: ' + JSON.stringify({ width: innerWidth, theme: document.documentElement.dataset.theme, rightOverhang: rightOverhang() }));
`); err != nil {
		t.Fatal(err)
	}
	if png, err := smokeWin.CapturePage(); err == nil {
		os.WriteFile(filepath.Join(smokeDir, "window-tab-overflow.png"), png, 0o644)
	}
}

func TestSmokePastedCRLFAndFlush(t *testing.T) {
	path := filepath.Join(t.TempDir(), "paste-crlf.md")
	body := strings.Repeat("a", 100001)
	write(t, path, "begin\r\n"+body)
	if _, err := smokeWin.Page().Eval(fmt.Sprintf("const path = %q;\n", path) + `
const wait = async (fn) => {
  for (let i = 0; i < 200; i++) {
    if (fn()) return;
    await new Promise(r => setTimeout(r, 25));
  }
  throw Error('timed out opening the CRLF fixture');
};
await wait(() => globalThis.__app);
const app = globalThis.__app, {view} = app;
await app.Host.openPath(path);
await wait(() => app.tabs().active === 'paste-crlf.md');
view.dispatch({selection:{anchor:5}});
// Exercise the paste handler without changing the system clipboard.
const paste = new Event('paste', {bubbles:true, cancelable:true});
Object.defineProperty(paste, 'clipboardData', {value:{files:[], types:['text/plain'], getData:type=>type === 'text/plain' ? '\na\nb\r\nc' : ''}});
view.contentDOM.dispatchEvent(paste);
await app.push();
if (view.state.doc.lines !== 5 || await app.Host.content(app.id()) !== view.state.sliceDoc()) throw Error('pending paste was not synchronized');
await app.actions.save();
await app.actions['close-tab']();
await wait(() => app.tabs().active !== 'paste-crlf.md');
`); err != nil {
		t.Fatal(err)
	}
	if read(t, path) != "begin\r\na\r\nb\r\nc\r\n"+body {
		t.Fatal("multiline paste did not preserve CRLF on disk")
	}
}
