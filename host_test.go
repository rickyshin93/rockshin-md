package main

import (
	"encoding/json/v2"
	"fmt"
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
	got, err := listDir(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, e := range got.Entries {
		names = append(names, e.Name)
		if got.Prefix+e.Name != filepath.Join(dir, e.Name) || e.Dir != (e.Name == "zeta") {
			t.Errorf("entry %+v", e)
		}
	}
	if want := "zeta A.markdown b.md notes.txt"; strings.Join(names, " ") != want {
		t.Fatalf("got %q, want %q", strings.Join(names, " "), want)
	}
	encoded, err := json.Marshal(got.Entries)
	if err != nil || strings.Contains(string(encoded), `"dir":false`) || !strings.Contains(string(encoded), `"dir":true`) {
		t.Fatalf("entry kinds on the bridge: %s, %v", encoded, err)
	}
	unchanged, err := listDir(dir, got.Version)
	if err != nil || unchanged.Version != got.Version || len(unchanged.Entries) != 0 {
		t.Fatalf("unchanged directory: %+v, %v", unchanged, err)
	}
	if err := os.Rename(filepath.Join(dir, "b.md"), filepath.Join(dir, "B.md")); err != nil {
		t.Fatal(err)
	}
	changed, err := listDir(dir, got.Version)
	if err != nil || changed.Version == got.Version || len(changed.Entries) != 4 || changed.Entries[2].Name != "B.md" {
		t.Fatalf("renamed file: %+v, %v", changed, err)
	}
	if err := os.Rename(filepath.Join(dir, "B.md"), filepath.Join(dir, ".backup")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "B.md"), 0o755); err != nil {
		t.Fatal(err)
	}
	directory, err := listDir(dir, changed.Version)
	if err != nil || directory.Version == changed.Version || len(directory.Entries) != 4 || directory.Entries[0].Name != "B.md" || !directory.Entries[0].Dir {
		t.Fatalf("entry kind changed: %+v, %v", directory, err)
	}
}

func TestListDirKeepsTheFirstSortedEntries(t *testing.T) {
	dir := t.TempDir()
	write := func(name string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for i := maxEntries + 32; i >= 1; i-- {
		write(fmt.Sprintf("Note-%04d.md", i))
	}
	if err := os.Mkdir(filepath.Join(dir, "z-last-folder"), 0o700); err != nil {
		t.Fatal(err)
	}
	first, err := listDir(dir, "")
	if err != nil || len(first.Entries) != maxEntries {
		t.Fatalf("listing has %d entries: %v", len(first.Entries), err)
	}
	if first.Entries[0] != (DirectoryEntry{Name: "z-last-folder", Dir: true}) {
		t.Fatalf("folder sorted after documents: %+v", first.Entries[0])
	}
	for i, entry := range first.Entries[1:] {
		if entry.Name != fmt.Sprintf("Note-%04d.md", i+1) || entry.Dir {
			t.Fatalf("entry %d: %+v", i+1, entry)
		}
	}
	write("z-last-document.md")
	unchanged, err := listDir(dir, first.Version)
	if err != nil || unchanged.Version != first.Version || len(unchanged.Entries) != 0 {
		t.Fatalf("out-of-range document invalidated the visible list: %v", err)
	}
	write("a-first-document.md")
	changed, err := listDir(dir, first.Version)
	if err != nil || changed.Version == first.Version || len(changed.Entries) != maxEntries || changed.Entries[1].Name != "a-first-document.md" {
		t.Fatalf("new document not included in the visible list: %v", err)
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
	got := unreferenced(dir, "assets", []string{"![](assets/in%20open%20doc.png)"}, "")
	if len(got) != 1 || got[0] != filepath.Join(dir, "assets", "orphan.png") {
		t.Fatalf("got %v", got)
	}
	asset := func(name string) string { return filepath.Join(dir, "assets", name) }
	if got := unreferenced(dir, "assets", nil, asset("from below.png")); len(got) != 0 {
		t.Fatalf("targeted cleanup missed the encoded reference: %v", got)
	}
	if got := unreferenced(dir, "assets", nil, asset("orphan.png")); len(got) != 1 || got[0] != asset("orphan.png") {
		t.Fatalf("targeted cleanup found %v", got)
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
	large := filepath.Join(dir, "sub", "large.md")
	write(t, large, "hello\n")
	if err := os.Truncate(large, maxSearch+1); err != nil {
		t.Fatal(err)
	}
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

func TestWalkDocumentsKeepsLexicalOrderAndExclusions(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"A/nested.MD", "B.markdown", "z.TXT", ".hidden/x.md", "node_modules/x.md", "image.png"} {
		path := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		write(t, path, "searchable\r\n")
	}
	root := dir + string(filepath.Separator)
	listed := new(Host).ListFiles(root)
	hits := searchFiles(root, "searchable")
	want := []string{"A/nested.MD", "B.markdown", "z.TXT"}
	if len(listed) != len(want) || len(hits) != len(want) {
		t.Fatalf("listed %v, searched %v", listed, hits)
	}
	for i, name := range want {
		path := filepath.Join(dir, filepath.FromSlash(name))
		if listed[i] != (Entry{Name: name, Path: path}) || hits[i].Name != name || hits[i].Path != path {
			t.Fatalf("item %d: %v, %v", i, listed[i], hits[i])
		}
	}
	if one := new(Host).ListFiles(listed[1].Path); len(one) != 1 || one[0].Name != "." {
		t.Fatalf("single-file root: %v", one)
	}
	if !isDocumentName("guide.marKdown") || isDocumentName("guide.markdown.png") {
		t.Fatal("extension matching changed")
	}
}

func TestSearchExcerptUsesOriginalUnicodeOffsets(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "notes.md")
	write(t, path, "无关的一行\r\n"+strings.Repeat("Ⱥ", 200)+" Ergebnis RÉSUMÉ理赔\r\n")
	hits := searchFiles(dir, " résumé理赔 ")
	if len(hits) != 1 || hits[0].Line != 2 || !strings.HasSuffix(hits[0].Text, "Ergebnis RÉSUMÉ理赔") {
		t.Fatalf("hits %+v", hits)
	}
}

func TestFoldedIndexKeepsOriginalOffsets(t *testing.T) {
	var scratch []byte
	for _, tc := range []struct{ line, needle, original string }{
		{"leading Ⱥ ⱥ K RÉSUMÉ", "résumé", "RÉSUMÉ"},
		{"plain lowercase text", "lowercase", "lowercase"},
		{"leading Ⱥ and Unicode", "leading ⱥ", "leading Ⱥ"},
		{"prefix 理赔备忘XYZ", "备忘xyz", "备忘XYZ"},
		{"missing", "none", "none"},
	} {
		var at int
		at, scratch = foldedIndex([]byte(tc.line), []byte(tc.needle), scratch)
		if want := strings.Index(tc.line, tc.original); at != want {
			t.Fatalf("foldedIndex(%q, %q) = %d, want %d", tc.line, tc.needle, at, want)
		}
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
