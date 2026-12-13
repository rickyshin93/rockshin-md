package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/egoist/mygo"
	"github.com/rickyshin93/rockshin-md/locales"
)

const (
	maxFiles  = 5000
	maxHits   = 300
	maxSearch = 2 << 20 // files larger than this are not searched
)

func isDocumentName(name string) bool {
	ext := filepath.Ext(name)
	return strings.EqualFold(ext, ".md") || strings.EqualFold(ext, ".markdown") || strings.EqualFold(ext, ".txt")
}

// Image cleanup must also count references in notes hidden from search.
func walkDocs(root string, includeHidden bool, fn func(path string) bool) error {
	info, err := os.Stat(root)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		if info.Mode().IsRegular() && (includeHidden || !strings.HasPrefix(info.Name(), ".")) && isDocumentName(info.Name()) {
			fn(root)
		}
		return nil
	}

	var scanErr error
	var walk func(string) bool
	walk = func(dir string) bool {
		f, err := os.Open(dir)
		if err != nil {
			scanErr = err
			return true
		}
		items, err := f.ReadDir(-1)
		f.Close()
		if err != nil {
			scanErr = err
		}
		// Keep the lexical order of WalkDir, with only the items that can
		// contribute to the result participating in the sort.
		items = slices.DeleteFunc(items, func(item fs.DirEntry) bool {
			name := item.Name()
			if strings.HasPrefix(name, ".") && (!includeHidden || name == ".git") {
				return true
			}
			if item.IsDir() {
				return name == "node_modules"
			}
			if !isDocumentName(name) {
				return true
			}
			if item.Type()&os.ModeSymlink != 0 {
				info, err := os.Stat(filepath.Join(dir, name))
				if err != nil {
					scanErr = err
					return true
				}
				return !info.Mode().IsRegular()
			}
			return !item.Type().IsRegular()
		})
		slices.SortFunc(items, func(a, b fs.DirEntry) int { return strings.Compare(a.Name(), b.Name()) })
		for _, item := range items {
			path := filepath.Join(dir, item.Name())
			if item.IsDir() {
				if !walk(path) {
					return false
				}
			} else if !fn(path) {
				return false
			}
		}
		return true
	}
	walk(root)
	return scanErr
}

func directoryPrefix(dir string) string {
	return strings.TrimSuffix(filepath.Join(dir, "_"), "_")
}

func relativeDocument(root, prefix, path string) string {
	if path == root {
		return "."
	}
	return filepath.ToSlash(strings.TrimPrefix(path, prefix))
}

// ListFiles lists the documents under a folder, for opening one by name.
func (h *Host) ListFiles(root string) []Entry {
	out := []Entry{}
	prefix := directoryPrefix(root)
	walkDocs(root, false, func(path string) bool {
		out = append(out, Entry{Name: relativeDocument(root, prefix, path), Path: path})
		return len(out) < maxFiles
	})
	return out
}

// Hit is a line of a document that a search found.
type Hit struct {
	Path string `json:"path"`
	Name string `json:"name"` // the path below the folder searched
	Line int    `json:"line"`
	Text string `json:"text"`
}

// A CR on the buffer boundary may be the first half of CRLF.
func documentLines(data []byte, atEOF bool) (int, []byte, error) {
	if i := bytes.IndexAny(data, "\r\n"); i >= 0 {
		end := i + 1
		if data[i] == '\r' {
			if end == len(data) && !atEOF {
				return 0, nil, nil
			}
			if end < len(data) && data[end] == '\n' {
				end++
			}
		}
		return end, data[:i], nil
	}
	if atEOF && len(data) > 0 {
		return len(data), data, nil
	}
	return 0, nil, nil
}

// searchFiles finds the lines containing query, whatever its case, in
// the documents under root.
func searchFiles(root, query string) []Hit {
	hits := []Hit{}
	needle := []byte(strings.ToLower(strings.TrimSpace(query)))
	if len(needle) == 0 {
		return hits
	}
	buffer := make([]byte, 64<<10)
	var folded []byte
	prefix := directoryPrefix(root)
	files := 0
	walkDocs(root, false, func(path string) bool {
		files++
		f, err := os.Open(path)
		if err != nil {
			return files < maxFiles
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil || info.Size() > maxSearch {
			return files < maxFiles
		}
		sc := bufio.NewScanner(f)
		sc.Split(documentLines)
		sc.Buffer(buffer, maxSearch+1)
		var rel string
		for line := 1; len(hits) < maxHits && sc.Scan(); line++ {
			token := sc.Bytes()
			// Keep a larger buffer the scanner allocated for the next file.
			if cap(token) > cap(buffer) {
				buffer = token[:cap(token)]
			}
			var at int
			at, folded = foldedIndex(token, needle, folded)
			if at < 0 {
				continue
			}
			if rel == "" {
				rel = relativeDocument(root, prefix, path)
			}
			hits = append(hits, Hit{Path: path, Name: rel, Line: line, Text: excerpt(token, at)})
		}
		return files < maxFiles && len(hits) < maxHits
	})
	return hits
}

// foldedIndex keeps already-lowercase ASCII in the scanner's buffer. If a
// suffix needs folding, only matches in that suffix need their offset mapped.
func foldedIndex(line, needle, scratch []byte) (int, []byte) {
	for first, c := range line {
		if c < utf8.RuneSelf && (c < 'A' || c > 'Z') {
			continue
		}
		scratch = appendLowercase(append(scratch[:0], line[:first]...), line[first:])
		at := bytes.Index(scratch, needle)
		if at >= first {
			at = first + searchOffset(line[first:], at-first)
		}
		return at, scratch
	}
	return bytes.Index(line, needle), scratch
}

func appendLowercase(dst, line []byte) []byte {
	for i := 0; i < len(line); {
		c := line[i]
		if c < utf8.RuneSelf {
			if 'A' <= c && c <= 'Z' {
				c += 'a' - 'A'
			}
			dst = append(dst, c)
			i++
			continue
		}
		r, size := utf8.DecodeRune(line[i:])
		dst = utf8.AppendRune(dst, unicode.ToLower(r))
		i += size
	}
	return dst
}

// Map the match back to the original UTF-8 line. A case mapping can change a rune's byte width.
func searchOffset(text []byte, at int) int {
	for i := 0; i < len(text); {
		if at <= 0 {
			return i
		}
		r, size := utf8.DecodeRune(text[i:])
		at -= utf8.RuneLen(unicode.ToLower(r))
		i += size
	}
	return len(text)
}

// excerpt cuts a long line down to what surrounds a match.
func excerpt(text []byte, at int) string {
	start, end := max(0, at-40), min(len(text), at+120)
	for start > 0 && !utf8.RuneStart(text[start]) {
		start--
	}
	for end < len(text) && !utf8.RuneStart(text[end]) {
		end++
	}
	out := bytes.TrimSpace(text[start:end])
	if start > 0 {
		return "…" + string(out)
	}
	return string(out)
}

// SearchFiles searches the documents under a folder.
func (h *Host) SearchFiles(root, query string) []Hit { return searchFiles(root, query) }

// unused returns a name like base that nothing in dir has: "未命名.md", "未命名 2.md".
func (s *Store) unused(dir, base, ext string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	canonical := canon(dir)
	for n := 1; ; n++ {
		name := base + ext
		if n > 1 {
			name = fmt.Sprintf("%s %d%s", base, n, ext)
		}
		path := filepath.Join(dir, name)
		if _, err := os.Lstat(path); err == nil {
			continue
		}
		// An open file can have been moved away while its tab still owns the path.
		dest := filepath.Join(canonical, name)
		occupied := false
		for _, d := range s.docs {
			if d.owns(dest) {
				occupied = true
				break
			}
		}
		if !occupied {
			return path
		}
	}
}

// CreateFile makes an empty document in a folder of the file tree.
func (h *Host) CreateFile(dir string) (string, error) {
	path := h.store.unused(dir, locales.Untitled(), ".md")
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return "", err
	}
	return path, file.Close()
}

// CreateFolder makes a folder in a folder of the file tree.
func (h *Host) CreateFolder(dir string) (string, error) {
	path := h.store.unused(dir, locales.NewFolder(), "")
	return path, os.Mkdir(path, 0o755)
}

// RenamePath changes a file or folder name and updates all affected windows.
func (h *Host) RenamePath(path, name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `/:\`) {
		return "", errors.New(locales.InvalidName())
	}
	if info, err := os.Stat(path); err == nil && !info.IsDir() && filepath.Ext(name) == "" {
		name += filepath.Ext(path)
	}
	next := filepath.Join(filepath.Dir(path), name)
	if next == path {
		return path, nil
	}
	ids, err := h.store.Rename(path, next)
	if err != nil {
		return "", err
	}
	for _, id := range ids {
		h.changed(h.owner(id))
	}
	return next, nil
}

// TrashPath moves a file or folder of the file tree to the Trash, once
// the user agrees; the tabs of the documents in it close.
func (h *Host) TrashPath(ctx context.Context, path string) (bool, error) {
	win := mygo.CallerWindow(ctx)
	res, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent: win, Type: mygo.MessageWarning, Message: locales.TrashConfirm(filepath.Base(path)),
		Buttons: []string{locales.Trash(), locales.Cancel()}, CancelButton: 1, DestructiveButtons: []int{0},
	})
	if err != nil || res.Button != 0 {
		return false, err
	}
	return h.trash(path, mygo.Shell.TrashItem)
}

func (h *Host) trash(path string, move func(string) error) (bool, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return false, err
	}
	// Removing a link does not remove its target. For real folders, flush
	// each owning page once, even when a window has many tabs inside.
	var closing []Doc
	if info.Mode()&os.ModeSymlink == 0 {
		root := canon(path)
		flushed := make(map[*mygo.Window]bool)
		for _, id := range h.store.Under(root) {
			win := h.owner(id)
			if win != nil && !flushed[win] {
				if err := pushWindow(win); err != nil {
					return false, err
				}
				flushed[win] = true
			}
			doc, ok := h.store.Get(id)
			if !ok || !under(root, doc.Path) {
				continue
			}
			if doc.Edited && !h.settle(win, id, false) {
				return false, nil
			}
			closing = append(closing, doc)
		}
	}
	if err := move(path); err != nil {
		return false, err
	}
	for _, doc := range closing {
		// A different window may have edited or saved as during a prompt.
		if current, ok := h.store.Get(doc.ID); ok && current.Path == doc.Path && current.text == doc.text {
			h.removeTab(doc.ID)
		}
	}
	return true, nil
}

// MenuEntry uses edit:* for native editing commands and an empty ID and label for a separator.
type MenuEntry struct {
	ID       string      `json:"id"`
	Label    string      `json:"label"`
	Disabled bool        `json:"disabled,omitempty"`
	Checked  bool        `json:"checked,omitempty"`
	Submenu  []MenuEntry `json:"submenu,omitempty"`
}

// Popup shows a context menu at the mouse and returns the ID of the item
// chosen, "" if none was.
func (h *Host) Popup(ctx context.Context, entries []MenuEntry) string {
	chosen := make(chan string, 1)
	var build func([]MenuEntry) []*mygo.MenuItem
	build = func(entries []MenuEntry) []*mygo.MenuItem {
		var items []*mygo.MenuItem
		for _, e := range entries {
			item := &mygo.MenuItem{Label: e.Label, Disabled: e.Disabled}
			switch {
			case e.ID == "edit:cut", e.ID == "edit:copy", e.ID == "edit:paste", e.ID == "edit:selectAll":
				item.Role = mygo.MenuRole(strings.TrimPrefix(e.ID, "edit:"))
			case e.Label == "":
				item = mygo.Separator()
			case len(e.Submenu) > 0:
				item.Submenu = build(e.Submenu)
			default:
				if e.Checked {
					item.Type, item.Checked = mygo.MenuItemCheckbox, true
				}
				item.Click = func(*mygo.MenuItem, *mygo.Window) {
					select {
					case chosen <- e.ID:
					default:
					}
				}
			}
			items = append(items, item)
		}
		return items
	}
	mygo.NewMenu(build(entries)).Popup(mygo.CallerWindow(ctx))
	// The menu is closed by now; the item's click may still be on its way.
	select {
	case id := <-chosen:
		return id
	case <-time.After(200 * time.Millisecond):
		return ""
	}
}

// SaveHTML asks where to save a document exported as a web page, and
// writes it there. It returns the file, or "" when the user canceled.
func (h *Host) SaveHTML(ctx context.Context, id int, html string) (string, error) {
	name := locales.Untitled() + ".html"
	if d, ok := h.store.Get(id); ok {
		name = strings.TrimSuffix(d.Name, filepath.Ext(d.Name)) + ".html"
		if d.Path != "" {
			name = filepath.Join(filepath.Dir(d.Path), name)
		}
	}
	path, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent: mygo.CallerWindow(ctx), DefaultPath: name,
		Filters: []mygo.FileFilter{{Name: "HTML", Extensions: []string{"html"}}},
	})
	if err != nil || path == "" {
		return "", err
	}
	return path, writeFile(path, html)
}
