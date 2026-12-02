package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/rickyshin93/rockshin-md/locales"
)

func write(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	// File systems stamp coarsely: make sure a rewrite is seen as newer.
	stamp := time.Now().Add(time.Duration(len(text)) * time.Second)
	os.Chtimes(path, stamp, stamp)
}

func read(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestStoreReadsExactBytesBeforeCheckingExternalChanges(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "mixed.md")
	text := strings.Repeat("中文\x00\xff\r\n", 20_000) + "last line"
	write(t, path, text)
	s := newStore(dir)
	doc, err := s.Open(path)
	if err != nil || doc.text != text {
		t.Fatalf("open copied %d of %d bytes: %v", len(doc.text), len(text), err)
	}
	stamp := time.Now().Add(time.Second)
	if err := os.Chtimes(path, stamp, stamp); err != nil {
		t.Fatal(err)
	}
	if after, reloaded := s.Check(doc.ID); reloaded || after.Conflict || after.text != text {
		t.Fatalf("touch changed the document: reloaded=%v conflict=%v bytes=%d", reloaded, after.Conflict, len(after.text))
	}
	text = "changed" + text
	write(t, path, text)
	if after, reloaded := s.Check(doc.ID); !reloaded || after.Conflict || after.text != text {
		t.Fatalf("reload lost data: reloaded=%v conflict=%v bytes=%d", reloaded, after.Conflict, len(after.text))
	}
	if err := os.Truncate(path, maxDoc+1); err != nil {
		t.Fatal(err)
	}
	if after, reloaded := s.Check(doc.ID); reloaded || !after.Conflict || after.text != text {
		t.Fatalf("oversize file replaced current text: reloaded=%v conflict=%v bytes=%d", reloaded, after.Conflict, len(after.text))
	}
}

func TestStoreRestoresBackgroundFileOnDemand(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "background.md")
	write(t, path, "before\r\n")
	s := newStore(dir)
	doc, err := s.openDeferred(path)
	if err != nil {
		t.Fatal(err)
	}
	write(t, path, "after\r\n")
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if _, reloaded := s.Check(doc.ID); reloaded {
		t.Fatal("checking focus read a background file")
	}
	if _, err := s.Save(doc.ID, false); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Text(doc.ID); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("first access to a missing file: %v", err)
	}
	write(t, path, "after\r\n")
	if reopened, err := s.Open(path); err != nil || reopened.ID != doc.ID {
		t.Fatalf("opening a restored tab: %+v, %v", reopened, err)
	}
	if text, err := s.Text(doc.ID); err != nil || text != "after\r\n" {
		t.Fatalf("loaded %q, %v", text, err)
	}
	s.Set(doc.ID, "our edit\r\n")
	write(t, path, "external edit\r\n")
	if _, err := s.Save(doc.ID, false); !errors.Is(err, errConflict) || read(t, path) != "external edit\r\n" {
		t.Fatalf("save overwrote a newer file: %v", err)
	}
}

func TestStoreCleanSaveLeavesExternalChanges(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "external.md")
	write(t, path, "original\r\n")
	s := newStore(dir)
	doc, err := s.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	write(t, path, "changed outside\r\n")
	if _, err := s.Save(doc.ID, false); err != nil {
		t.Fatal(err)
	}
	if after, reloaded := s.Check(doc.ID); !reloaded || after.text != "changed outside\r\n" {
		t.Fatalf("focus check: %+v, reloaded=%v", after, reloaded)
	}
}

func TestStoreChecksSameSizeExternalChanges(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "note.md")
	write(t, path, "one\r\n")
	s := newStore(dir)
	doc, err := s.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	stamp := time.Now().Add(time.Hour)
	if err := os.Chtimes(path, stamp, stamp); err != nil {
		t.Fatal(err)
	}
	if _, reloaded := s.Check(doc.ID); reloaded {
		t.Fatal("touching a file caused a reload")
	}
	write(t, path, "two\r\n")
	if got, reloaded := s.Check(doc.ID); !reloaded || got.Edited || got.text != "two\r\n" {
		t.Fatalf("same-size edit: reloaded=%v edited=%v text=%q", reloaded, got.Edited, got.text)
	}
}

func TestStoreOpenSave(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "a.md")
	write(t, path, "one")
	before, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	s := newStore(filepath.Join(dir, "drafts"))
	doc, err := s.Open(path)
	if err != nil || doc.Name != "a.md" || doc.Edited {
		t.Fatalf("open: %+v %v", doc, err)
	}
	if again, _ := s.Open(path); again.ID != doc.ID {
		t.Fatal("the same file opened twice")
	}
	if doc, _ = s.Set(doc.ID, "two"); !doc.Edited {
		t.Fatal("not edited after a change")
	}
	if doc, _ = s.Set(doc.ID, "one"); doc.Edited {
		t.Fatal("edited after changing back to the file's text")
	}
	s.Set(doc.ID, "two")
	if doc, err = s.Save(doc.ID, false); err != nil || doc.Edited || read(t, path) != "two" {
		t.Fatalf("save: %+v %v %q", doc, err, read(t, path))
	}
	after, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if after.Mode().Perm() != before.Mode().Perm() {
		t.Fatalf("permissions changed from %v to %v", before.Mode().Perm(), after.Mode().Perm())
	}
	if left, _ := filepath.Glob(filepath.Join(dir, ".*tmp")); len(left) != 0 {
		t.Fatalf("temporary files left: %v", left)
	}
}

func TestStoreOtherAppChangesFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "a.md")
	write(t, path, "one")
	s := newStore(dir)
	doc, _ := s.Open(path)

	// Unedited: the document follows the file.
	write(t, path, "theirs")
	if doc, reloaded := s.Check(doc.ID); !reloaded || doc.Edited {
		t.Fatalf("check: %+v %v", doc, reloaded)
	}
	if text, _ := s.Text(doc.ID); text != "theirs" {
		t.Fatalf("text %q", text)
	}

	// Edited: neither text is dropped without the user saying which.
	s.Set(doc.ID, "mine")
	write(t, path, "theirs again")
	if _, err := s.Save(doc.ID, false); !errors.Is(err, errConflict) || err.Error() != locales.ConflictMessage() || read(t, path) != "theirs again" {
		t.Fatalf("save over another app's change: %v, file %q", err, read(t, path))
	}
	if doc, _ := s.Get(doc.ID); !doc.Conflict {
		t.Fatal("no conflict reported")
	}
	if doc, err := s.Save(doc.ID, true); err != nil || doc.Conflict || read(t, path) != "mine" {
		t.Fatalf("keep mine: %+v %v", doc, err)
	}

	// Or the file's text is taken.
	s.Set(doc.ID, "mine 2")
	write(t, path, "theirs 3")
	s.Check(doc.ID)
	if doc, err := s.Revert(doc.ID); err != nil || doc.Conflict || doc.Edited {
		t.Fatalf("revert: %+v %v", doc, err)
	}
	if text, _ := s.Text(doc.ID); text != "theirs 3" {
		t.Fatalf("text %q", text)
	}

	// A file only touched is not a change.
	stamp := time.Now().Add(time.Hour)
	os.Chtimes(path, stamp, stamp)
	s.Set(doc.ID, "mine 3")
	if _, err := s.Save(doc.ID, false); err != nil {
		t.Fatalf("save after touch: %v", err)
	}

	// A deleted file is not written again behind the user's back.
	os.Remove(path)
	s.Set(doc.ID, "mine 4")
	if _, err := s.Save(doc.ID, false); !errors.Is(err, errConflict) {
		t.Fatalf("save of a deleted file: %v", err)
	}
	if _, err := os.Stat(path); err == nil {
		t.Fatal("the deleted file came back")
	}
}

func TestStoreUntitled(t *testing.T) {
	dir := t.TempDir()
	s := newStore(filepath.Join(dir, "drafts"))
	a, b := s.New(), s.New()
	if a.Name != "未命名" || b.Name != "未命名 2" || a.Edited {
		t.Fatalf("names %q %q", a.Name, b.Name)
	}
	s.Set(a.ID, "draft text")
	if _, err := s.Save(a.ID, false); err != nil {
		t.Fatal(err)
	}
	tab, ok := s.sessionTab(a.ID)
	if !ok || read(t, tab.Draft) != "draft text" {
		t.Fatalf("draft %+v", tab)
	}
	if _, ok := s.sessionTab(b.ID); ok {
		t.Fatal("an empty untitled document is in the session")
	}

	// The next run brings it back, and saving it for real ends the draft.
	next := newStore(filepath.Join(dir, "drafts"))
	doc := next.restore(tab.Draft, tab.Name, false)
	if text, _ := next.Text(doc.ID); text != "draft text" || !doc.Edited || doc.Name != "未命名" {
		t.Fatalf("restored %+v %q", doc, text)
	}
	path := filepath.Join(dir, "saved.md")
	if doc, err := next.SaveAs(doc.ID, path); err != nil || doc.Path != canon(path) || doc.Name != "saved.md" || doc.Edited {
		t.Fatalf("save as: %+v %v", doc, err)
	}
	if _, err := os.Stat(tab.Draft); err == nil || read(t, path) != "draft text" {
		t.Fatal("the draft outlived the save")
	}

	// A closed untitled document takes its draft with it.
	s.Close(a.ID, false)
	c := s.New()
	s.Set(c.ID, "x")
	s.Save(c.ID, false)
	tab, _ = s.sessionTab(c.ID)
	s.Close(c.ID, false)
	if _, err := os.Stat(tab.Draft); err == nil {
		t.Fatal("the draft of a closed document is left")
	}
}

func TestStoreRestoresBackgroundDraftOnDemand(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "draft.md")
	original := "# Draft\r\n\r\nKeep this text.\r\n"
	write(t, path, original)
	before, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	s := newStore(dir)
	doc := s.restore(path, "未命名 2", true)
	if !doc.Edited || !doc.deferred || doc.text != "" || doc.Name != "未命名 2" {
		t.Fatalf("restored draft: %+v", doc)
	}
	if tab, ok := s.sessionTab(doc.ID); !ok || tab.Draft != path || tab.Name != doc.Name {
		t.Fatalf("unopened draft missing from session: %+v", tab)
	}
	if saved, err := s.Save(doc.ID, false); err != nil || !saved.deferred {
		t.Fatalf("saving an unopened draft: %+v, %v", saved, err)
	}
	if after, err := os.Stat(path); err != nil || !after.ModTime().Equal(before.ModTime()) || read(t, path) != original {
		t.Fatalf("unopened draft was rewritten: %v", err)
	}
	if text, err := s.Text(doc.ID); err != nil || text != original {
		t.Fatalf("opened draft: %q, %v", text, err)
	}
	if _, err := s.Set(doc.ID, original+"Edited\r\n"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Save(doc.ID, false); err != nil || read(t, path) != original+"Edited\r\n" {
		t.Fatalf("saving the opened draft: %v", err)
	}
	if missing := s.restore(filepath.Join(dir, "absent.md"), "缺失", true); missing.Edited || missing.deferred {
		t.Fatalf("restored missing draft: %+v", missing)
	}
	empty := filepath.Join(dir, "empty.md")
	write(t, empty, "")
	if doc := s.restore(empty, "空", true); doc.Edited || doc.deferred {
		t.Fatalf("restored empty draft: %+v", doc)
	}
}

func TestStoreDoesNotRewriteUnchangedDraft(t *testing.T) {
	s := newStore(t.TempDir())
	doc := s.New()
	if _, err := s.Set(doc.ID, "draft text\r\n"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Save(doc.ID, false); err != nil {
		t.Fatal(err)
	}
	first, err := os.Stat(doc.draft)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Save(doc.ID, false); err != nil {
		t.Fatal(err)
	}
	second, err := os.Stat(doc.draft)
	if err != nil || !os.SameFile(first, second) {
		t.Fatalf("unchanged draft replaced: %v", err)
	}
	if err := os.Remove(doc.draft); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Save(doc.ID, false); err != nil || read(t, doc.draft) != "draft text\r\n" {
		t.Fatalf("deleted draft not restored: %v", err)
	}
	if _, err := s.Set(doc.ID, "newer text\r\n"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Save(doc.ID, false); err != nil || read(t, doc.draft) != "newer text\r\n" {
		t.Fatalf("changed draft not saved: %v", err)
	}
}

func TestSession(t *testing.T) {
	file := filepath.Join(t.TempDir(), "session.json")
	want := session{Windows: []sessionWindow{{Tabs: []sessionTab{{Path: "/a.md"}, {Draft: "/d/1.md", Name: "未命名"}}, Active: 1}}}
	if err := writeSession(file, want); err != nil {
		t.Fatal(err)
	}
	got := readSession(file)
	if len(got.Windows) != 1 || got.Windows[0].Active != 1 || got.Windows[0].Tabs[1] != want.Windows[0].Tabs[1] {
		t.Fatalf("got %+v", got)
	}
	if empty := readSession(filepath.Join(t.TempDir(), "none.json")); len(empty.Windows) != 0 {
		t.Fatalf("got %+v", empty)
	}
}

func TestSessionSkipsUnchangedWrite(t *testing.T) {
	file := filepath.Join(t.TempDir(), "session.json")
	want := session{Windows: []sessionWindow{{Tabs: []sessionTab{{Path: "/a.md"}, {Path: "/b.md"}}}}}
	if err := writeSession(file, want); err != nil {
		t.Fatal(err)
	}
	stamp := time.Unix(100, 0)
	if err := os.Chtimes(file, stamp, stamp); err != nil {
		t.Fatal(err)
	}
	if err := writeSession(file, readSession(file)); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	if !info.ModTime().Equal(stamp) {
		t.Fatal("unchanged session was rewritten")
	}
	want.Windows[0].Active = 1
	if err := writeSession(file, want); err != nil {
		t.Fatal(err)
	}
	if got := readSession(file); len(got.Windows) != 1 || got.Windows[0].Active != 1 {
		t.Fatalf("changed selection was not saved: %+v", got)
	}
}

func TestStoreFollowsRename(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "notes"), 0o755)
	write(t, filepath.Join(dir, "notes", "a.md"), "one")
	write(t, filepath.Join(dir, "notes-2.md"), "two")
	s := newStore(dir)
	a, _ := s.Open(filepath.Join(dir, "notes", "a.md"))
	b, _ := s.Open(filepath.Join(dir, "notes-2.md"))
	if ids := s.Under(filepath.Join(dir, "notes")); len(ids) != 1 || ids[0] != a.ID {
		t.Fatalf("under: %v", ids)
	}
	os.Rename(filepath.Join(dir, "notes"), filepath.Join(dir, "docs"))
	if ids := s.Moved(filepath.Join(dir, "notes"), filepath.Join(dir, "docs")); len(ids) != 1 {
		t.Fatalf("moved: %v", ids)
	}
	if doc, _ := s.Get(a.ID); doc.Path != canon(filepath.Join(dir, "docs", "a.md")) {
		t.Fatalf("path %q", doc.Path)
	}
	if doc, _ := s.Get(b.ID); doc.Path != canon(filepath.Join(dir, "notes-2.md")) {
		t.Fatalf("a file that only starts alike moved: %q", doc.Path)
	}
	s.Set(a.ID, "three")
	if _, err := s.Save(a.ID, false); err != nil || read(t, filepath.Join(dir, "docs", "a.md")) != "three" {
		t.Fatalf("save after rename: %v", err)
	}
}

// The dialog gives a path as the user reached it; the tree and the session give the real one.
func TestStoreSaveAsKnowsTheFileAgain(t *testing.T) {
	real := t.TempDir()
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(real, link); err != nil {
		t.Skip(err)
	}
	s := newStore(t.TempDir())
	doc := s.New()
	s.Set(doc.ID, "text")
	saved, err := s.SaveAs(doc.ID, filepath.Join(link, "a.md"))
	if err != nil {
		t.Fatal(err)
	}
	if again, _ := s.Open(filepath.Join(real, "a.md")); again.ID != saved.ID {
		t.Fatalf("the file saved as %q opened in a second tab as %q", saved.Path, again.Path)
	}
}
