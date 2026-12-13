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
	got, err := unreferenced(dir, "assets", []string{"![](assets/in%20open%20doc.png)"}, "")
	if err != nil || len(got) != 1 || got[0] != filepath.Join(dir, "assets", "orphan.png") {
		t.Fatalf("got %v", got)
	}
	asset := func(name string) string { return filepath.Join(dir, "assets", name) }
	if got, err := unreferenced(dir, "assets", nil, asset("from below.png")); err != nil || len(got) != 0 {
		t.Fatalf("targeted cleanup missed the encoded reference: %v", got)
	}
	if got, err := unreferenced(dir, "assets", nil, asset("orphan.png")); err != nil || len(got) != 1 || got[0] != asset("orphan.png") {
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

	next, err := newHost(dir).RenamePath(filepath.Join(dir, "a.md"), "renamed")
	if err != nil || next != filepath.Join(dir, "renamed.md") {
		t.Fatalf("rename: %q %v", next, err)
	}
	os.WriteFile(filepath.Join(dir, "taken.md"), nil, 0o644)
	if _, err := newHost(dir).RenamePath(next, "taken"); err == nil {
		t.Fatal("renamed onto an existing file")
	}
	if _, err := newHost(dir).RenamePath(next, "a/b"); err == nil {
		t.Fatal("renamed into another folder")
	}
	if got := newStore(dir).unused(dir, "renamed", ".md"); got != filepath.Join(dir, "renamed 2.md") {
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

func TestCleanupReadsPastSearchLimit(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "assets"), 0o700); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(dir, "assets", "used.png"), "image")
	write(t, filepath.Join(dir, "a.md"), "first document")
	write(t, filepath.Join(dir, "z.md"), "![](assets/used.png)")
	if got, err := unreferenced(dir, "assets", make([]string, maxFiles-1), ""); err != nil || len(got) != 0 {
		t.Fatalf("referenced file marked unused at search limit: %v", got)
	}
}

func TestCleanupRecognizesEncodedImageNames(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "assets"), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"a+b.png", "x(1).png", "图 1.png"} {
		write(t, filepath.Join(dir, "assets", name), "image")
	}
	write(t, filepath.Join(dir, "notes.md"), "50% done\n![](assets/a+b.png)\n![](assets/x(1).png)\n![](assets/%e5%9b%be%201.png)")
	if got, err := unreferenced(dir, "assets", nil, ""); err != nil || len(got) != 0 {
		t.Fatalf("raw or encoded image name missed: %v", got)
	}
	write(t, filepath.Join(dir, "notes.md"), "![](assets/a%2Bb.png)\n![](assets/x%281%29.png)\n![](assets/图%201.png)")
	if got, err := unreferenced(dir, "assets", nil, ""); err != nil || len(got) != 0 {
		t.Fatalf("encoded image name missed: %v", got)
	}
}

func TestCleanupStopsWhenDocumentCannotBeRead(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "assets"), 0o700); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(dir, "assets", "used.png"), "image")
	if err := os.Symlink("missing", filepath.Join(dir, "notes.md")); err != nil {
		t.Fatal(err)
	}
	if got, err := unreferenced(dir, "assets", nil, ""); err == nil || len(got) != 0 {
		t.Fatalf("incomplete scan offered files for deletion: %v", got)
	}
}

func TestImageImportChecksEvenLocalFiles(t *testing.T) {
	dir := t.TempDir()
	if _, err := importImage(dir, "assets", filepath.Join(dir, "missing.png")); !os.IsNotExist(err) {
		t.Fatalf("missing image accepted: %v", err)
	}
}

func TestRenameRejectsWindowsPathSeparator(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "a.md")
	write(t, path, "text")
	if _, err := newHost(dir).RenamePath(path, `sub\name.md`); err == nil {
		t.Fatal("accepted a Windows path as a file name")
	}
}

func TestRenameOntoMissingOpenDocument(t *testing.T) {
	dir := t.TempDir()
	h := newHost(dir)
	src, dest := filepath.Join(dir, "source.md"), filepath.Join(dir, "target.md")
	write(t, src, "source")
	write(t, dest, "target")
	other, err := h.store.Open(dest)
	if err != nil {
		t.Fatal(err)
	}
	h.store.Set(other.ID, "unsaved target", other.Revision)
	if err := os.Rename(dest, dest+".old"); err != nil {
		t.Fatal(err)
	}
	if _, err := h.RenamePath(src, "target"); err == nil {
		t.Fatal("renamed onto a path held by a missing open document")
	}
	if read(t, src) != "source" {
		t.Fatal("source changed on failed rename")
	}
}

func TestTrashSettlesOnlyAffectedDocumentsBeforeMoving(t *testing.T) {
	dir := t.TempDir()
	h := newHost(dir)
	folder := filepath.Join(dir, "notes")
	if err := os.Mkdir(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	inside, outside := filepath.Join(folder, "one.md"), filepath.Join(dir, "two.md")
	for _, path := range []string{inside, outside} {
		write(t, path, "before")
		d, err := h.store.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := h.store.Set(d.ID, "latest", d.Revision); err != nil {
			t.Fatal(err)
		}
	}
	if moved, err := h.trash(folder, func(path string) error {
		if path != folder || read(t, inside) != "latest" || read(t, outside) != "before" {
			t.Error("move attempted without saving only the affected document")
		}
		return os.ErrPermission
	}); moved || err != os.ErrPermission || len(h.store.Under(folder)) != 1 {
		t.Fatal("failed move must keep the document open and report the error")
	}
}

func TestTrashLinkLeavesTargetAlone(t *testing.T) {
	dir := t.TempDir()
	h := newHost(dir)
	target, link := filepath.Join(dir, "target.md"), filepath.Join(dir, "link.md")
	write(t, target, "before")
	if err := os.Symlink(target, link); err != nil {
		t.Skip(err)
	}
	d, err := h.store.Open(target)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.store.Set(d.ID, "latest", d.Revision); err != nil {
		t.Fatal(err)
	}
	if moved, err := h.trash(link, func(string) error { return nil }); !moved || err != nil || read(t, target) != "before" {
		t.Fatal("trashing a link must leave the target untouched")
	}
}

func TestSearchExactLimitAndLinkedRoot(t *testing.T) {
	dir := t.TempDir()
	h := newHost(dir)
	write(t, filepath.Join(dir, "limit.md"), strings.Repeat("a", maxSearch-5)+"match")
	if got := h.SearchFiles(dir, "match"); len(got) != 1 {
		t.Error("last unterminated line exactly at the search limit was skipped")
	}
	write(t, filepath.Join(dir, "small.md"), "found")
	link := filepath.Join(t.TempDir(), "linked")
	if err := os.Symlink(dir, link); err != nil {
		t.Fatal(err)
	}
	if files := h.ListFiles(link); len(files) != 2 {
		t.Errorf("linked quick open returned %v", files)
	}
	if hits := h.SearchFiles(link, "found"); len(hits) != 1 || hits[0].Name != "small.md" {
		t.Errorf("linked root search: %v", hits)
	}
}

func TestCleanupPreservesIndirectImageReferences(t *testing.T) {
	dir := t.TempDir()
	assets := filepath.Join(dir, "assets")
	if err := os.Mkdir(assets, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"IMG.png", "a(1).png", "b&c.png", "A B.png", "unused.png"} {
		write(t, filepath.Join(assets, file), "data")
	}
	write(t, filepath.Join(dir, "ref.md"), "![](assets/img.png)\n![](assets/a\\(1\\).png)\n<img src=\"assets/b&amp;c.png\">\n![](assets/a%20b.png)")
	if files, err := unreferenced(dir, "assets", nil, ""); err != nil || len(files) != 1 || filepath.Base(files[0]) != "unused.png" {
		t.Fatalf("cleanup would remove referenced images: %v, %v", files, err)
	}
}

func TestStoreImageDoesNotTrustFilenameAlone(t *testing.T) {
	dir := t.TempDir()
	data := []byte("original")
	name, err := storeImage(dir, "assets", "test.png", data)
	if err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(dir, name), "modified")
	again, err := storeImage(dir, "assets", "test.png", data)
	if err != nil || read(t, filepath.Join(dir, again)) != "original" || read(t, filepath.Join(dir, name)) != "modified" {
		t.Fatalf("re-inserting a changed image lost one version: %q, %q, %v", name, again, err)
	}
}

func TestLongImageName(t *testing.T) {
	dir := t.TempDir()
	path, err := storeImage(dir, "assets", strings.Repeat("a", 249)+".png", []byte("original"))
	if err != nil || read(t, filepath.Join(dir, path)) != "original" {
		t.Fatalf("cannot import a legal filename after adding the hash: %v", err)
	}
}

func TestCreateFileSkipsAMissingOpenDocument(t *testing.T) {
	dir := t.TempDir()
	h := newHost(dir)
	name, err := h.CreateFile(dir)
	if err != nil {
		t.Fatal(err)
	}
	d, err := h.store.Open(name)
	if err != nil {
		t.Fatal(err)
	}
	h.store.Set(d.ID, "unsaved", d.Revision)
	if err = os.Rename(name, name+".moved"); err != nil {
		t.Fatal(err)
	}
	next, err := h.CreateFile(dir)
	if err != nil || name == next {
		t.Fatalf("new file would open the old unsaved tab: %q, %v", next, err)
	}
}

func TestCleanupIncludesHiddenNotesWithoutListingThem(t *testing.T) {
	dir := t.TempDir()
	assets := filepath.Join(dir, "assets")
	if err := os.Mkdir(assets, 0o700); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(assets, "used.png"), "image")
	write(t, filepath.Join(dir, ".draft.md"), "![](assets/used.png)")
	if files, err := unreferenced(dir, "assets", nil, ""); err != nil || len(files) != 0 {
		t.Fatalf("hidden note lost an image: %v, %v", files, err)
	}
	if len(new(Host).ListFiles(dir)) != 0 {
		t.Fatal("a hidden note should stay out of Quick Open")
	}
}

func TestSearchUsesEditorLineBreaks(t *testing.T) {
	dir := t.TempDir()
	for _, text := range []string{"first\rhit one\rhit two\rend", "first\rhit one\r\nhit two\nend", strings.Repeat("x", (64<<10)-1) + "\r\nhit one\rhit two"} {
		write(t, filepath.Join(dir, "letter.md"), text)
		hits := searchFiles(dir, "hit")
		if len(hits) != 2 || hits[0].Line != 2 || hits[0].Text != "hit one" || hits[1].Line != 3 || hits[1].Text != "hit two" {
			t.Errorf("wrong line mapping for CR/CRLF: %+v", hits)
		}
	}
}
