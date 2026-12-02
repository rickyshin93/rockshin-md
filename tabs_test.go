package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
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
