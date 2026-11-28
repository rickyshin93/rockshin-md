package main

import (
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStoreImage(t *testing.T) {
	dir := t.TempDir()
	rel, err := storeImage(dir, "assets", "截图 2026 (1).PNG", []byte("png"))
	if err != nil {
		t.Fatal(err)
	}
	if want := "assets/截图-2026--1-8f8cbb7d.png"; rel != want {
		t.Fatalf("got %q, want %q", rel, want)
	}
	if again, _ := storeImage(dir, "assets", "截图 2026 (1).PNG", []byte("png")); again != rel {
		t.Fatalf("same image stored twice: %q", again)
	}
	if got, _ := os.ReadFile(filepath.Join(dir, rel)); string(got) != "png" {
		t.Fatalf("content %q", got)
	}
	if _, err := storeImage(dir, "assets", "run.sh", []byte("x")); err == nil {
		t.Fatal("a script was stored as an image")
	}
}

func TestImportImage(t *testing.T) {
	dir, other := t.TempDir(), t.TempDir()
	os.MkdirAll(filepath.Join(dir, "img"), 0o755)
	os.WriteFile(filepath.Join(dir, "img", "a.png"), []byte("a"), 0o644)
	os.WriteFile(filepath.Join(other, "b.png"), []byte("b"), 0o644)
	if rel, err := importImage(dir, "assets", filepath.Join(dir, "img", "a.png")); err != nil || rel != "img/a.png" {
		t.Fatalf("in place: %q %v", rel, err)
	}
	rel, err := importImage(dir, "media/img", filepath.Join(other, "b.png"))
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(filepath.Join(dir, rel)); string(got) != "b" || !strings.HasPrefix(rel, "media/img/b-") {
		t.Fatalf("copied %q to %q", got, rel)
	}
}

func TestServeImage(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "a.png"), []byte("a"), 0o644)
	os.WriteFile(filepath.Join(dir, "secret.txt"), []byte("s"), 0o644)
	for path, code := range map[string]int{"/a.png": 200, "/secret.txt": 403, "/missing.png": 404} {
		w := httptest.NewRecorder()
		src := &url.URL{Scheme: "img", Host: "localhost", Path: "/" + strings.TrimPrefix(filepath.ToSlash(dir), "/") + path}
		serveImage(w, httptest.NewRequest("GET", src.String(), nil))
		if w.Code != code {
			t.Errorf("%s: got %d, want %d", path, w.Code, code)
		}
	}
}

func TestListDir(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"b.md", "A.markdown", "notes.txt", "image.png", ".hidden.md"} {
		os.WriteFile(filepath.Join(dir, name), nil, 0o644)
	}
	os.MkdirAll(filepath.Join(dir, "zeta"), 0o755)
	os.MkdirAll(filepath.Join(dir, ".git"), 0o755)
	got, err := listDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, e := range got {
		names = append(names, e.Name)
		if e.Path != filepath.Join(dir, e.Name) || e.Dir != (e.Name == "zeta") {
			t.Errorf("entry %+v", e)
		}
	}
	if want := "zeta A.markdown b.md notes.txt"; strings.Join(names, " ") != want {
		t.Fatalf("got %q, want %q", strings.Join(names, " "), want)
	}
}

func TestUnreferenced(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "assets"), 0o755)
	for _, name := range []string{"used.png", "in open doc.png", "by other.png", "orphan.png", "notes.txt"} {
		os.WriteFile(filepath.Join(dir, "assets", name), nil, 0o644)
	}
	os.WriteFile(filepath.Join(dir, "a.md"), []byte("![](assets/used.png)"), 0o644)
	os.WriteFile(filepath.Join(dir, "b.md"), []byte("<img src=\"assets/by other.png\">"), 0o644)
	// A document in a folder below can use them too.
	os.WriteFile(filepath.Join(dir, "assets", "from below.png"), nil, 0o644)
	os.MkdirAll(filepath.Join(dir, "chapter"), 0o755)
	os.WriteFile(filepath.Join(dir, "chapter", "c.md"), []byte("![](../assets/from%20below.png)"), 0o644)
	got := unreferenced(dir, "assets", []string{"![](assets/in%20open%20doc.png)"})
	if len(got) != 1 || got[0] != filepath.Join(dir, "assets", "orphan.png") {
		t.Fatalf("got %v", got)
	}
}

func TestSearchAndRename(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "sub"), 0o755)
	os.MkdirAll(filepath.Join(dir, "node_modules", "x"), 0o755)
	os.WriteFile(filepath.Join(dir, "a.md"), []byte("first\nHello World\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "sub", "b.md"), []byte("你好 hello\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "node_modules", "x", "c.md"), []byte("hello\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "d.png"), []byte("hello\n"), 0o644)
	hits := searchFiles(dir, " HELLO ")
	if len(hits) != 2 || hits[0].Name != "a.md" || hits[0].Line != 2 || hits[0].Text != "Hello World" || hits[1].Name != "sub/b.md" {
		t.Fatalf("hits %+v", hits)
	}
	if len(searchFiles(dir, "")) != 0 {
		t.Fatal("an empty query found something")
	}

	next, err := renamePath(filepath.Join(dir, "a.md"), "renamed")
	if err != nil || next != filepath.Join(dir, "renamed.md") {
		t.Fatalf("rename: %q %v", next, err)
	}
	os.WriteFile(filepath.Join(dir, "taken.md"), nil, 0o644)
	if _, err := renamePath(next, "taken"); err == nil {
		t.Fatal("renamed onto an existing file")
	}
	if _, err := renamePath(next, "a/b"); err == nil {
		t.Fatal("renamed into another folder")
	}
	if got := unused(dir, "renamed", ".md"); got != filepath.Join(dir, "renamed 2.md") {
		t.Fatalf("unused: %q", got)
	}
}

func TestSettings(t *testing.T) {
	s := Settings{FontSize: 99, LineWidth: 10, Theme: "nope", Appearance: "x", ImageDir: "../outside"}.normalize()
	if s.FontSize != 28 || s.LineWidth != 480 || s.Theme != "default" || s.Appearance != "system" || s.ImageDir != "assets" {
		t.Fatalf("got %+v", s)
	}
	if got := (Settings{ImageDir: " media/img/ ", FontSize: 16}).normalize().ImageDir; got != "media/img" {
		t.Fatalf("image dir %q", got)
	}
	if got := loadSettings(filepath.Join(t.TempDir(), "none.json")); got != defaultSettings {
		t.Fatalf("defaults %+v", got)
	}
}
