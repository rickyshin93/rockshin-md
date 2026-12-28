package main

import (
	json "encoding/json/v2"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/egoist/mygo"
)

func TestStartupFilesRetainPreviousTabsWithoutLoadingTheirText(t *testing.T) {
	dir := canon(t.TempDir())
	host := newHost(dir)
	const previousText = "# Previous\r\n\r\nKeep the original bytes.\r\n"
	previous := filepath.Join(dir, "previous.md")
	target := filepath.Join(dir, "target.md")
	other := filepath.Join(dir, "other.md")
	for path, text := range map[string]string{previous: previousText, target: "# Target\r\n", other: "# Other\n"} {
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	windows := []sessionWindow{{Tabs: []sessionTab{{Path: previous}, {Path: target}}}}
	initial := host.prepareSession(windows, []string{other, target})
	if len(initial.first.ids) != 3 || initial.first.active != initial.first.ids[1] {
		t.Fatalf("expected to reuse the requested tab in place: %+v", initial.first)
	}
	if !slices.Equal(initial.recent, []string{other, target}) {
		t.Fatalf("recent paths: %v", initial.recent)
	}
	old, ok := host.store.Get(initial.first.ids[0])
	if !ok || old.Path != previous || !old.deferred || old.text != "" {
		t.Fatalf("previous tab was not deferred: %+v", old)
	}
	if text, err := host.store.Text(old.ID); err != nil || text != previousText {
		t.Fatalf("previous tab loaded %q, %v", text, err)
	}
	if text, err := host.store.Text(initial.first.active); err != nil || text != "# Target\r\n" {
		t.Fatalf("requested tab loaded %q, %v", text, err)
	}
}

func TestStartupFilesKeepSavedActiveWhenNothingCanBeOpened(t *testing.T) {
	dir := t.TempDir()
	host := newHost(dir)
	draft := filepath.Join(dir, "draft.md")
	if err := os.WriteFile(draft, []byte("# Retained draft\r\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	windows := []sessionWindow{{Tabs: []sessionTab{{Draft: draft, Name: "未命名"}}}}
	initial := host.prepareSession(windows, []string{filepath.Join(dir, "missing.md")})
	if len(initial.recent) != 0 || len(initial.first.ids) != 1 || initial.first.active != initial.first.ids[0] {
		t.Fatalf("expected the saved draft: %+v", initial)
	}
	doc, ok := host.store.Get(initial.first.active)
	if !ok || doc.deferred || doc.text != "# Retained draft\r\n" {
		t.Fatalf("saved draft not loaded: %+v", doc)
	}
}

func TestQuitWithNoWindowsPreservesLastClosedSession(t *testing.T) {
	h := newHost(t.TempDir())
	last := session{Windows: []sessionWindow{{Tabs: []sessionTab{{Path: "/notes/a.md"}}}}}
	if err := writeSession(h.sessionFile, last); err != nil {
		t.Fatal(err)
	}
	before := read(t, h.sessionFile)
	h.beforeQuit(&mygo.QuitEvent{})
	if got := read(t, h.sessionFile); got != before {
		t.Fatalf("last window session lost on quit: %s", got)
	}
}

func TestFinishQuitRestoresUpdateRelaunch(t *testing.T) {
	h := newHost(t.TempDir())
	quits, relaunches := 0, 0
	h.quit = func() { quits++ }
	h.relaunch = func() { relaunches++ }

	h.requestRelaunch()
	h.finishQuit()

	if quits != 0 || relaunches != 2 {
		t.Fatalf("quit %d, relaunch %d; want only repeated relaunch", quits, relaunches)
	}
	if !h.quitting.Load() {
		t.Fatal("prepared quit was not marked")
	}
}

func TestCancelRelaunchDropsUpdateRelaunch(t *testing.T) {
	h := newHost(t.TempDir())
	quits, relaunches := 0, 0
	h.quit = func() { quits++ }
	h.relaunch = func() { relaunches++ }

	h.requestRelaunch()
	h.cancelRelaunch()
	h.finishQuit()

	if quits != 1 || relaunches != 1 {
		t.Fatalf("quit %d, relaunch %d; want ordinary quit after cancellation", quits, relaunches)
	}
}

func TestRestoreSkipsDuplicateFilesWithinAndAcrossWindows(t *testing.T) {
	dir := t.TempDir()
	h := newHost(dir)
	file := sessionTab{Path: filepath.Join(dir, "note.md")}
	other := sessionTab{Path: filepath.Join(dir, "other.md")}
	write(t, file.Path, "text")
	write(t, other.Path, "other")
	first := h.restoreWindow(sessionWindow{Tabs: []sessionTab{file, file}, Active: 1}, true)
	if len(first.ids) != 1 || first.active != first.ids[0] {
		t.Fatalf("duplicate tab: %+v", first)
	}
	h.wins[&mygo.Window{}] = &first
	second := h.restoreWindow(sessionWindow{Tabs: []sessionTab{file, other}}, true)
	if len(second.ids) != 1 || second.ids[0] == first.active {
		t.Fatalf("two windows sharing the same document: %+v", second)
	}
}

func TestRestoreDoesNotDeleteUnreadableDraft(t *testing.T) {
	dir := t.TempDir()
	h := newHost(dir)
	name := filepath.Join(dir, "draft.md")
	if err := os.Symlink("temporarily-missing.md", name); err != nil {
		t.Fatal(err)
	}
	h.restoreWindow(sessionWindow{Tabs: []sessionTab{{Draft: name}}}, true)
	if _, err := os.Lstat(name); err != nil {
		t.Fatalf("draft removed after read failure: %v", err)
	}
}

func TestDisabledAutosaveStillFlushesDrafts(t *testing.T) {
	dir := t.TempDir()
	h := newHost(dir)
	h.settings.Autosave = false
	draft := h.store.New()
	file := filepath.Join(dir, "notes.md")
	write(t, file, "before")
	doc, err := h.store.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	h.store.Set(draft.ID, "draft", draft.Revision)
	h.store.Set(doc.ID, "edit", doc.Revision)
	h.wins[nil] = &tabs{ids: []int{doc.ID, draft.ID}}
	h.Flush(t.Context())
	if read(t, file) != "before" || read(t, draft.draft) != "draft" {
		t.Fatal("blur must save only drafts when autosave is off")
	}
}

func TestPendingAutosaveHonorsNewSetting(t *testing.T) {
	dir := t.TempDir()
	synctest.Test(t, func(t *testing.T) {
		h := newHost(dir)
		file := filepath.Join(dir, "notes.md")
		write(t, file, "before")
		doc, err := h.store.Open(file)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := h.SetContent(doc.ID, "edit", doc.Revision); err != nil {
			t.Fatal(err)
		}
		h.mu.Lock()
		h.settings.Autosave = false
		h.timers[doc.ID].Reset(0)
		h.mu.Unlock()
		time.Sleep(autosaveDelay)
		synctest.Wait()
		if got := read(t, file); got != "before" {
			t.Fatalf("pending timer saved %q after disabling autosave", got)
		}
	})
}

func TestRestoreDoesNotShareOneDraftAcrossTabs(t *testing.T) {
	dir := t.TempDir()
	h := newHost(dir)
	draft := sessionTab{Draft: filepath.Join(dir, "one.md"), Name: "未命名"}
	write(t, draft.Draft, "mine")
	first := h.restoreWindow(sessionWindow{Tabs: []sessionTab{draft, draft}, Active: 1}, true)
	h.wins[&mygo.Window{}] = &first
	second := h.restoreWindow(sessionWindow{Tabs: []sessionTab{draft}}, true)
	if len(first.ids) != 1 || first.active != first.ids[0] || len(second.ids) != 0 {
		t.Fatalf("same draft may be closed or overwritten by a second tab: %+v %+v", first, second)
	}
}

func TestSettingsWriteFailureDoesNotChangeAutosave(t *testing.T) {
	h := newHost(t.TempDir())
	h.settingsFile = filepath.Join(h.settingsFile, "missing", "settings.json")
	before := h.GetSettings()
	next := before
	next.Autosave = !before.Autosave
	if err := h.SetSettings(next); err == nil {
		t.Fatal("expected a write error")
	}
	if h.GetSettings() != before {
		t.Fatal("failed preference write still changed the running editor")
	}
}

func TestReenablingAutosaveSchedulesPendingText(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "before.md")
	write(t, file, "before")
	synctest.Test(t, func(t *testing.T) {
		h := newHost(dir)
		h.settings.Autosave = false
		d, err := h.store.Open(file)
		if err != nil {
			t.Fatal(err)
		}
		h.wins[nil] = &tabs{ids: []int{d.ID}, active: d.ID}
		if _, err := h.SetContent(d.ID, "after", d.Revision); err != nil {
			t.Fatal(err)
		}
		if err := h.SetSettings(defaultSettings); err != nil {
			t.Fatal(err)
		}
		time.Sleep(autosaveDelay)
		synctest.Wait()
		if got := read(t, file); got != "after" {
			t.Fatalf("edits still not saved after re-enabling: %s", got)
		}
	})
}

func TestTabStateWireFormatKeepsExplicitEmptyOpen(t *testing.T) {
	empty := ""
	data, err := json.Marshal(TabState{Text: &empty, Jump: &Jump{}})
	if err != nil {
		t.Fatal(err)
	}
	if got := string(data); !strings.Contains(got, `"text":""`) || !strings.Contains(got, `"jump":{}`) {
		t.Fatalf("explicit empty activation lost on the wire: %s", got)
	}
	data, err = json.Marshal(TabState{})
	if err != nil {
		t.Fatal(err)
	}
	if got := string(data); strings.Contains(got, `"text"`) || strings.Contains(got, `"jump"`) {
		t.Fatalf("metadata event gained an activation: %s", got)
	}
}

func TestJumpIsSentToTheWindowOwningTheTab(t *testing.T) {
	h := newHost(t.TempDir())
	one, two := &mygo.Window{}, &mygo.Window{}
	h.wins[one], h.wins[two] = &tabs{}, &tabs{}
	d := h.store.New()
	owned, fresh := h.selectTab(two, d, nil)
	if owned != two || fresh.Text == nil || fresh.Jump != nil {
		t.Fatal("first open did not include text")
	}
	jump := &Jump{Anchor: "section"}
	owner, opened := h.selectTab(one, d, jump)
	if owner != two || opened.Jump != jump || opened.Active != d.ID || opened.Text != nil || len(h.wins[one].ids) != 0 {
		t.Fatal("a cross-window link must activate the original tab without creating a duplicate")
	}
}

func TestReopeningExistingTabRequestsActivationWithoutMovingCaret(t *testing.T) {
	h := newHost(t.TempDir())
	win := &mygo.Window{}
	d := h.store.New()
	h.wins[win] = &tabs{ids: []int{d.ID}, active: d.ID}
	_, opened := h.selectTab(win, d, nil)
	if opened.Jump == nil || *opened.Jump != (Jump{}) || opened.Text != nil {
		t.Fatal("explicit reopen is indistinguishable from a metadata event")
	}
}
