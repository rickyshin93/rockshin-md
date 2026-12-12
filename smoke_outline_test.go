//go:build smoke

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

func TestSmokeOutlineEdits(t *testing.T) {
	const count = 2500
	var doc strings.Builder
	for i := 0; i < count; i++ {
		fmt.Fprintf(&doc, "## Section %d\n\nBody paragraph with some text.\n\n", i)
	}
	path := filepath.Join(t.TempDir(), "outline-edits.md")
	if err := os.WriteFile(path, []byte(doc.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	type timings struct {
		OpenMs   float64              `json:"openMs"`
		Samples  map[string][]float64 `json:"samples"`
		KeptLast bool                 `json:"keptLast"`
	}
	result, err := mygo.EvalAs[timings](smokeWin.Page(), fmt.Sprintf("const path = %q, count = %d;\n", path, count)+`
const wait = async (what, ready) => {
  for (let i = 0; i < 300; i++) {
    if (ready()) return;
    await new Promise(r => setTimeout(r, 20));
  }
  throw Error(what);
};
await wait('app', () => globalThis.__app);
const { view, Host, parsed, tabs } = globalThis.__app;
const sidebar = document.getElementById('sidebar'), toggle = document.getElementById('side-toggle');
const wasHidden = sidebar.hidden, previousTab = document.querySelector('#side-tabs .on'), previousDoc = tabs().active;
if (wasHidden) toggle.click();
const tab = document.querySelector('#side-tabs [data-tab=outline]'), box = document.getElementById('outline');
tab.click();
const opened = performance.now();
await Host.openPath(path);
await wait('open outline', () => tabs().active === 'outline-edits.md' && box.children.length === count);
const openMs = performance.now() - opened;
await wait('parsed', parsed);
const last = box.lastElementChild, samples = { rename: [], newline: [], insertHeading: [] };
function edit(kind, changes) {
  view.dispatch({ changes });
  void box.scrollHeight;
  // Re-selecting the open panel runs its normal refresh immediately, outside the edit debounce.
  const started = performance.now();
  tab.click();
  void box.scrollHeight;
  samples[kind].push(performance.now() - started);
}
for (let i = 0; i < 7; i++) {
  edit('rename', { from: view.state.doc.line(1).to, insert: 'x' });
  if (box.firstElementChild.textContent !== 'Section 0' + 'x'.repeat(i + 1)) throw Error('renamed heading');
  edit('newline', { from: view.state.doc.line(2).to, insert: '\n' });
  edit('insertHeading', { from: view.state.doc.line(3).from, insert: '### Inserted\n\n' });
  if (box.children.length !== count + i + 1 || !box.children[1].matches('.o3')) throw Error('inserted heading');
}
// Let the editor's own debounced callback handle a level change and verify the shifted jump target.
view.dispatch({ changes: { from: 0, insert: '#' } });
await wait('debounced outline refresh', () => box.firstElementChild.matches('.o3'));
const keptLast = last === box.lastElementChild;
box.lastElementChild.click();
const line = view.state.doc.lineAt(view.state.selection.main.head);
if (line.text !== '## Section ' + (count - 1) || view.state.selection.main.head !== line.from) throw Error('stale outline jump');
view.dispatch({ changes: { from: 0, to: view.state.doc.line(2).from } });
tab.click();
if (box.children.length !== count + 6 || box.firstElementChild.textContent !== 'Inserted') throw Error('removed heading');
view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'Plain text' } });
tab.click();
if (!box.firstElementChild.matches('p') || box.children.length !== 1) throw Error('empty outline');
view.dispatch({ changes: { from: 0, insert: '# Again\n\n' } });
tab.click();
if (!box.firstElementChild.matches('.o1') || box.textContent !== 'Again') throw Error('outline after empty state');
document.querySelector('#tabs .on .close').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
await wait('restore document', () => tabs().active === previousDoc && !tabs().names.includes('outline-edits.md'));
previousTab?.click();
if (wasHidden) toggle.click();
return { openMs, samples, keptLast };
`)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("outline refresh (ms): %+v", result)
	if !result.KeptLast {
		t.Error("editing earlier headings replaced an unaffected outline row")
	}
	for action, samples := range result.Samples {
		slices.Sort(samples)
		if median := samples[len(samples)/2]; median > 16 {
			t.Errorf("%s: median outline refresh took %.1f ms, exceeding one frame", action, median)
		}
	}
}
