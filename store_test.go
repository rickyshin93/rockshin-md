package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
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
	s.Set(doc.ID, "our edit\r\n", doc.Revision)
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
	if doc, _ = s.Set(doc.ID, "two", doc.Revision); !doc.Edited {
		t.Fatal("not edited after a change")
	}
	if doc, _ = s.Set(doc.ID, "one", doc.Revision); doc.Edited {
		t.Fatal("edited after changing back to the file's text")
	}
	s.Set(doc.ID, "two", doc.Revision)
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
	s.Set(doc.ID, "mine", doc.Revision)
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
	s.Set(doc.ID, "mine 2", doc.Revision)
	write(t, path, "theirs 3")
	s.Check(doc.ID)
	doc, err := s.Revert(doc.ID)
	if err != nil || doc.Conflict || doc.Edited {
		t.Fatalf("revert: %+v %v", doc, err)
	}
	if text, _ := s.Text(doc.ID); text != "theirs 3" {
		t.Fatalf("text %q", text)
	}

	// A file only touched is not a change.
	stamp := time.Now().Add(time.Hour)
	os.Chtimes(path, stamp, stamp)
	s.Set(doc.ID, "mine 3", doc.Revision)
	if _, err := s.Save(doc.ID, false); err != nil {
		t.Fatalf("save after touch: %v", err)
	}

	// A deleted file is not written again behind the user's back.
	os.Remove(path)
	s.Set(doc.ID, "mine 4", doc.Revision)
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
	s.Set(a.ID, "draft text", a.Revision)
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
	s.Set(c.ID, "x", c.Revision)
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
	if _, err := s.Set(doc.ID, original+"Edited\r\n", doc.Revision); err != nil {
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
	if _, err := s.Set(doc.ID, "draft text\r\n", doc.Revision); err != nil {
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
	if _, err := s.Set(doc.ID, "newer text\r\n", doc.Revision); err != nil {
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
	if ids, err := s.Rename(filepath.Join(dir, "notes"), filepath.Join(dir, "docs")); err != nil || len(ids) != 1 {
		t.Fatalf("rename: %v, %v", ids, err)
	}
	if doc, _ := s.Get(a.ID); doc.Path != canon(filepath.Join(dir, "docs", "a.md")) {
		t.Fatalf("path %q", doc.Path)
	}
	if doc, _ := s.Get(b.ID); doc.Path != canon(filepath.Join(dir, "notes-2.md")) {
		t.Fatalf("a file that only starts alike moved: %q", doc.Path)
	}
	s.Set(a.ID, "three", a.Revision)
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
	s.Set(doc.ID, "text", doc.Revision)
	saved, err := s.SaveAs(doc.ID, filepath.Join(link, "a.md"))
	if err != nil {
		t.Fatal(err)
	}
	if again, _ := s.Open(filepath.Join(real, "a.md")); again.ID != saved.ID {
		t.Fatalf("the file saved as %q opened in a second tab as %q", saved.Path, again.Path)
	}
}

func TestStoreSaveChecksBytesEvenWithMatchingMetadata(t *testing.T) {
	for _, saveAs := range []bool{false, true} {
		t.Run(map[bool]string{false: "save", true: "save-as-same-file"}[saveAs], func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "note.md")
			write(t, path, "one")
			s := newStore(dir)
			doc, err := s.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			s.Set(doc.ID, "my version", doc.Revision)
			write(t, path, "two")
			if err := os.Chtimes(path, doc.disk.ModTime(), doc.disk.ModTime()); err != nil {
				t.Fatal(err)
			}
			if saveAs {
				doc, err = s.SaveAs(doc.ID, path)
			} else {
				doc, err = s.Save(doc.ID, false)
			}
			if !errors.Is(err, errConflict) || !doc.Conflict || doc.text != "my version" || read(t, path) != "two" {
				t.Fatalf("conflict=%v err=%v local=%q disk=%q", doc.Conflict, err, doc.text, read(t, path))
			}
		})
	}
}

func TestStoreSaveAsUsesAbsolutePath(t *testing.T) {
	dir := canon(t.TempDir())
	t.Chdir(dir)
	s := newStore(dir)
	doc := s.New()
	s.Set(doc.ID, "hello", doc.Revision)
	saved, err := s.SaveAs(doc.ID, "note.md")
	if err != nil {
		t.Fatal(err)
	}
	again, err := s.Open("note.md")
	if err != nil || again.ID != saved.ID || saved.Path != filepath.Join(dir, "note.md") {
		t.Fatalf("save as %q, reopened document %d instead of %d: %v", saved.Path, again.ID, saved.ID, err)
	}
}

func TestStoreSaveOfLongFilenameStillReplacesAtomically(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, strings.Repeat("a", 245)+".md")
	write(t, path, "before")
	keep, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	before, statErr := keep.Stat()
	closeErr := keep.Close()
	if statErr != nil {
		t.Fatal(statErr)
	}
	if closeErr != nil {
		t.Fatal(closeErr)
	}
	if err := writeFile(path, "after"); err != nil {
		t.Fatal(err)
	}
	if got := read(t, path); got != "after" {
		t.Fatalf("long filename saved %q", got)
	}
	after, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if os.SameFile(before, after) {
		t.Fatal("long filename caused in-place truncation")
	}
}

func TestDelayedEditCannotOverwriteReload(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "shared.md")
	write(t, path, "old")
	s := newStore(dir)
	before, err := s.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	write(t, path, "external")
	after, reloaded := s.Check(before.ID)
	if !reloaded {
		t.Fatal("expected a reload before the pending edit reached Go")
	}
	s.Set(before.ID, "old + delayed keystroke", before.Revision)
	if _, err := s.Save(before.ID, false); !errors.Is(err, errConflict) || read(t, path) != "external" {
		t.Fatalf("delayed edit overwrote the disk version after reload: %v", err)
	}
	reverted, err := s.Revert(after.ID)
	if err != nil {
		t.Fatal(err)
	}
	s.Set(reverted.ID, "fresh edit", reverted.Revision)
	if _, err := s.Save(after.ID, false); err != nil || read(t, path) != "fresh edit" {
		t.Fatalf("normal edit failed after using the disk version: %v", err)
	}
}

func TestStoreRecognizesCaseAliasesOnlyOnCaseInsensitiveVolumes(t *testing.T) {
	dir := t.TempDir()
	path, alias := filepath.Join(dir, "Note.md"), filepath.Join(dir, "note.md")
	write(t, path, "saved")
	_, err := os.Stat(alias)
	same := err == nil
	if errors.Is(err, os.ErrNotExist) {
		write(t, alias, "different file")
	} else if err != nil {
		t.Fatal(err)
	}
	s := newStore(dir)
	doc, err := s.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.Open(alias)
	if err != nil || (doc.ID == second.ID) != same {
		t.Errorf("shared file=%v, open IDs=%d and %d, err=%v", same, doc.ID, second.ID, err)
	}
	if second.ID != doc.ID {
		s.Close(second.ID, false)
	}
	draft := s.New()
	s.Set(draft.ID, "draft", draft.Revision)
	_, err = s.SaveAs(draft.ID, alias)
	if same && (err == nil || read(t, path) != "saved") {
		t.Fatal("Save As replaced a file already open under a case alias")
	}
	if !same && err != nil {
		t.Fatalf("distinct names were treated as aliases: %v", err)
	}
}

func TestStoreUnderVolumeRoot(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "a.md")
	write(t, file, "note")
	s := newStore(dir)
	doc, err := s.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.VolumeName(doc.Path) + string(filepath.Separator)
	if ids := s.Under(root); len(ids) != 1 || ids[0] != doc.ID {
		t.Fatalf("root %q does not include %q", root, doc.Path)
	}
}

func TestStoreConvergedEdits(t *testing.T) {
	for _, step := range []string{"focus", "save", "restored"} {
		t.Run(step, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "note.md")
			write(t, path, "original")
			s := newStore(dir)
			doc, err := s.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			if step == "restored" {
				if err := os.Rename(path, path+".old"); err != nil {
					t.Fatal(err)
				}
				if d, _ := s.Check(doc.ID); !d.Conflict {
					t.Fatal("deletion not detected")
				}
				if err := os.Rename(path+".old", path); err != nil {
					t.Fatal(err)
				}
			} else {
				s.Set(doc.ID, "same edit", doc.Revision)
				write(t, path, "same edit")
			}
			before, err := os.Stat(path)
			if err != nil {
				t.Fatal(err)
			}
			if step == "save" {
				doc, err = s.Save(doc.ID, false)
			} else {
				var reloaded bool
				doc, reloaded = s.Check(doc.ID)
				if reloaded {
					t.Fatal("identical text should retain the editor state")
				}
			}
			if err != nil || doc.Conflict || doc.Edited || doc.text != read(t, path) {
				t.Fatalf("identical versions still in conflict: edited=%v conflict=%v err=%v", doc.Edited, doc.Conflict, err)
			}
			if after, err := os.Stat(path); err != nil || !os.SameFile(before, after) {
				t.Fatal("unchanged file was rewritten")
			}
			s.Set(doc.ID, "next change", doc.Revision)
			if _, err := s.Save(doc.ID, false); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestStoreDistinctDraftsWithSameClockTick(t *testing.T) {
	dir := t.TempDir()
	synctest.Test(t, func(t *testing.T) {
		s := newStore(dir)
		first, second := s.New(), s.New()
		for _, doc := range []Doc{first, second} {
			s.Set(doc.ID, doc.Name, doc.Revision)
			if _, err := s.Save(doc.ID, false); err != nil {
				t.Fatal(err)
			}
		}
		if read(t, first.draft) != first.Name || read(t, second.draft) != second.Name {
			t.Fatal("one draft replaced another on the same clock tick")
		}
	})
}

func TestSaveAsOwnDraftKeepsFile(t *testing.T) {
	s := newStore(t.TempDir())
	d := s.New()
	s.Set(d.ID, "lasting", d.Revision)
	if _, err := s.Save(d.ID, false); err != nil {
		t.Fatal(err)
	}
	saved, err := s.SaveAs(d.ID, d.draft)
	if err != nil {
		t.Fatal(err)
	}
	s.Close(d.ID, false)
	if read(t, saved.Path) != "lasting" {
		t.Fatal("Save As removed its own output")
	}
}

func TestOtherDocumentCannotClaimAnOpenDraft(t *testing.T) {
	dir := t.TempDir()
	s := newStore(dir)
	original := s.New()
	s.Set(original.ID, "original", original.Revision)
	if _, err := s.Save(original.ID, false); err != nil {
		t.Fatal(err)
	}
	s.Set(original.ID, "newer", original.Revision)
	other := s.New()
	s.Set(other.ID, "unrelated", other.Revision)
	if _, err := s.SaveAs(other.ID, original.draft); err == nil || read(t, original.draft) != "original" {
		t.Error("another Save As took over the draft file")
	}
	doc, err := s.Open(original.draft)
	if err != nil || doc.ID != original.ID || doc.text != "newer" {
		t.Error("opening a draft path lost the latest in-memory text")
	}
}

func TestConflictSurvivesUndoWhenDiskCopyIsGone(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "note.md")
	write(t, path, "only copy")
	s := newStore(dir)
	d, err := s.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path, path+".moved"); err != nil {
		t.Fatal(err)
	}
	if after, _ := s.Check(d.ID); !after.Conflict {
		t.Fatal("missing conflict")
	}
	s.Set(d.ID, "edit", d.Revision)
	s.Set(d.ID, d.text, d.Revision)
	after, err := s.Save(d.ID, false)
	if !errors.Is(err, errConflict) || !after.Conflict || !after.Edited {
		t.Fatalf("undo left no disk copy and no close prompt: edited=%v conflict=%v err=%v", after.Edited, after.Conflict, err)
	}
	if err := os.Rename(path+".moved", path); err != nil {
		t.Fatal(err)
	}
	if after, _ := s.Check(d.ID); after.Conflict || after.Edited {
		t.Fatal("original file came back but the conflict stayed")
	}
}

func TestRenameFollowsCaseAliases(t *testing.T) {
	dir := t.TempDir()
	folder := filepath.Join(dir, "Notes")
	if err := os.Mkdir(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(folder, "A.md"), "original")
	alias := filepath.Join(dir, "notes", "a.md")
	if _, err := os.Stat(alias); os.IsNotExist(err) {
		t.Skip("case-sensitive filesystem")
	}
	s := newStore(dir)
	d, err := s.Open(alias)
	if err != nil {
		t.Fatal(err)
	}
	if ids := s.Under(folder); len(ids) != 1 || ids[0] != d.ID {
		t.Errorf("folder operation missed the open document: %v", ids)
	}
	moved := filepath.Join(dir, "Moved")
	if ids, err := s.Rename(folder, moved); err != nil || len(ids) != 1 {
		t.Fatalf("folder rename missed tab: %v, %v", ids, err)
	}
	next := filepath.Join(moved, "B.md")
	if ids, err := s.Rename(filepath.Join(moved, "A.md"), next); err != nil || len(ids) != 1 {
		t.Fatalf("file rename missed tab: %v, %v", ids, err)
	}
	s.Set(d.ID, "edited", d.Revision)
	if after, err := s.Save(d.ID, false); err != nil || after.Path != canon(next) || read(t, next) != "edited" {
		t.Fatalf("save after rename: %q, %v", after.Path, err)
	}
}

func TestRenameCannotTakeAnOpenDraft(t *testing.T) {
	dir := t.TempDir()
	s := newStore(dir)
	d := s.New()
	s.Set(d.ID, "draft", d.Revision)
	other := filepath.Join(dir, "other.md")
	write(t, other, "other")
	if _, err := s.Rename(other, d.draft); err == nil {
		t.Fatal("next draft save would overwrite renamed document")
	}
}

func TestStoreRejectsNonRegularDocuments(t *testing.T) {
	s := newStore(t.TempDir())
	if _, err := s.Open(os.DevNull); err == nil {
		t.Fatal("opened a device as an editable document")
	}
}

func TestCleanCloseNoticesMissingOrReplacedFile(t *testing.T) {
	for _, replacement := range []string{"missing", "directory"} {
		t.Run(replacement, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "note.md")
			write(t, path, "only copy")
			s := newStore(dir)
			d, err := s.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.Rename(path, path+".away"); err != nil {
				t.Fatal(err)
			}
			if replacement == "directory" {
				if err := os.Mkdir(path, 0o700); err != nil {
					t.Fatal(err)
				}
			}
			// No intervening focus event. Closing a clean tab also uses Save.
			got, err := s.Save(d.ID, false)
			if !errors.Is(err, errConflict) || !got.Edited || !got.Conflict || got.text != d.text {
				t.Fatalf("close would forget the only copy: edited=%v conflict=%v err=%v", got.Edited, got.Conflict, err)
			}
		})
	}
}

func TestFocusNoticesAtomicReplacementWithSameMetadata(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "note.md")
	write(t, path, "old")
	s := newStore(dir)
	d, err := s.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"new", "two"} {
		write(t, path+".new", text)
		if err := os.Chtimes(path+".new", d.disk.ModTime(), d.disk.ModTime()); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(path+".new", path); err != nil {
			t.Fatal(err)
		}
		got, reloaded := s.Check(d.ID)
		if !reloaded || got.text != text {
			t.Fatalf("stale after atomic replacement: %q, reloaded=%v", got.text, reloaded)
		}
	}
}

func TestOriginalReturningDoesNotBlockPendingEdits(t *testing.T) {
	for _, action := range []string{"save", "focus"} {
		t.Run(action, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "note.md")
			write(t, path, "base")
			s := newStore(dir)
			d, err := s.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			s.Set(d.ID, "local", d.Revision)
			write(t, path, "different")
			if got, _ := s.Check(d.ID); !got.Conflict {
				t.Fatal("missing conflict")
			}
			write(t, path, "base")
			if action == "focus" {
				got, reloaded := s.Check(d.ID)
				if reloaded || !got.Edited || got.Conflict || got.text != "local" {
					t.Fatalf("external change was undone but local edit stayed blocked: conflict=%v", got.Conflict)
				}
			}
			if got, err := s.Save(d.ID, false); err != nil || got.Conflict || read(t, path) != "local" {
				t.Fatalf("conflict stuck after original bytes returned: %v", err)
			}
		})
	}
}

func TestRenamingDraftDirectoryKeepsDeferredContent(t *testing.T) {
	dir := t.TempDir()
	oldDir := filepath.Join(dir, "drafts")
	if err := os.Mkdir(oldDir, 0o700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(oldDir, "copy.md")
	write(t, path, "unsaved")
	s := newStore(oldDir)
	d := s.restore(path, "draft", true)
	dest := filepath.Join(dir, "my-drafts")
	ids, err := s.Rename(oldDir, dest)
	if err != nil || len(ids) != 1 || ids[0] != d.ID {
		t.Fatalf("move lost the draft: %v, %v", ids, err)
	}
	if text, err := s.Text(d.ID); err != nil || text != "unsaved" {
		t.Fatalf("draft after rename: %q, %v", text, err)
	}
	if tab, ok := s.sessionTab(d.ID); !ok || tab.Draft != canon(filepath.Join(dest, "copy.md")) {
		t.Fatalf("stale session path: %v", tab)
	}
}
