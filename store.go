package main

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unsafe"

	"github.com/rickyshin93/rockshin-md/locales"
)

const maxDoc = 64 << 20

// errConflict is what saving returns when the file is no longer what the
// document was read from or last written as.
var errConflict error = conflictError{}

type conflictError struct{}

func (conflictError) Error() string { return locales.ConflictMessage() }

// Doc is an open document, which a tab shows.
type Doc struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
	// Path is the document's file, "" while it is untitled.
	Path string `json:"path"`
	// Edited reports text that is not in the document's file.
	Edited bool `json:"edited"`
	// Conflict reports that the file changed or went away while the
	// document had such text: saving would lose one of the two.
	Conflict bool `json:"conflict"`
	// Revision changes when a disk reload replaces the editor's starting text.
	Revision int `json:"revision"`

	text     string
	saved    [sha256.Size]byte // of the file's content, as last read or written
	disk     os.FileInfo       // identity and timestamps of the last disk snapshot
	stale    bool              // pending input was based on a revision before a reload
	size     int64
	draft    string // where an untitled document's text is kept between runs
	deferred bool   // a restored file or draft whose text will be read when first needed
}

// Store holds the open documents and does their file work: it reads and
// writes them, notices files changed by other apps, and keeps untitled
// documents as drafts, so that nothing typed is lost when the app goes.
type Store struct {
	mu   sync.Mutex
	dir  string // of the drafts
	next int
	docs map[int]*Doc
}

func newStore(dir string) *Store { return &Store{dir: dir, docs: map[int]*Doc{}} }

// A draft file belongs to its untitled document until Save As or close.
func (d *Doc) owns(path string) bool {
	if d.Path != "" {
		return sameDocumentPath(d.Path, path)
	}
	// Keep the session's original spelling. Resolve a draft's parent only
	// for matching filenames, never for every tab on every open.
	return strings.EqualFold(filepath.Base(d.draft), filepath.Base(path)) && sameDocumentPath(canon(d.draft), path)
}

func (s *Store) add(d *Doc) *Doc {
	s.next++
	d.ID = s.next
	s.docs[d.ID] = d
	return d
}

func (s *Store) get(id int) (*Doc, error) {
	if d := s.docs[id]; d != nil {
		return d, nil
	}
	return nil, errors.New(locales.DocumentClosed())
}

// Get returns a copy of a document's state.
func (s *Store) Get(id int) (Doc, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.docs[id]
	if d == nil {
		return Doc{}, false
	}
	return *d, true
}

// Text returns a document's text.
func (s *Store) Text(id int) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.get(id)
	if err != nil {
		return "", err
	}
	if err := d.load(); err != nil {
		return "", err
	}
	return d.text, nil
}

// New opens an untitled document, named apart from the other untitled ones.
func (s *Store) New() Doc { return s.restore("", "", false) }

// restore opens an untitled document with the text of a draft; without a
// draft, an empty one. Background drafts load their text when first used.
func (s *Store) restore(draft, name string, deferred bool) Doc {
	s.mu.Lock()
	defer s.mu.Unlock()
	if draft != "" {
		path := canon(draft)
		for _, open := range s.docs {
			if open.owns(path) {
				return *open
			}
		}
	}
	d := &Doc{Name: name, draft: draft}
	if draft == "" {
		d.draft = filepath.Join(s.dir, rand.Text()+".md")
	} else if deferred {
		if info, err := os.Stat(draft); err == nil && info.Mode().IsRegular() && info.Size() > 0 {
			d.deferred, d.Edited = true, true
		}
	} else if b, err := os.ReadFile(draft); err == nil {
		d.text = string(b)
		d.Edited = len(b) != 0
	}
	if d.Name == "" {
		names := make(map[string]struct{})
		for _, other := range s.docs {
			if other.Path == "" {
				names[other.Name] = struct{}{}
			}
		}
		for n := 1; ; n++ {
			name := "未命名"
			if n > 1 {
				name = fmt.Sprintf("未命名 %d", n)
			}
			if _, exists := names[name]; !exists {
				d.Name = name
				break
			}
		}
	}
	return *s.add(d)
}

func checkDocument(path string) error {
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return &os.PathError{Op: "open", Path: path, Err: os.ErrInvalid}
	}
	if info.Size() > maxDoc {
		return errors.New(locales.DocumentTooLarge())
	}
	return nil
}

func readDocument(path string) (string, [sha256.Size]byte, os.FileInfo, error) {
	var saved [sha256.Size]byte
	// Opening a named pipe would wait for a writer with the store locked.
	if err := checkDocument(path); err != nil {
		return "", saved, nil, err
	}
	f, err := os.Open(path)
	if err != nil {
		return "", saved, nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return "", saved, nil, err
	}
	if info.Size() > maxDoc {
		return "", saved, nil, errors.New(locales.DocumentTooLarge())
	}
	data := bytes.NewBuffer(make([]byte, 0, int(info.Size())+bytes.MinRead))
	if _, err := data.ReadFrom(io.LimitReader(f, maxDoc+1)); err != nil {
		return "", saved, nil, err
	}
	if data.Len() > maxDoc {
		return "", saved, nil, errors.New(locales.DocumentTooLarge())
	}
	b := data.Bytes()
	saved = sha256.Sum256(b)
	// Small documents do not need to keep the buffer's spare capacity.
	if len(b) < bytes.MinRead {
		return string(b), saved, info, nil
	}
	// This buffer is never reused or exposed as bytes. Its contents become the immutable document text.
	return unsafe.String(unsafe.SliceData(b), len(b)), saved, info, nil
}

func (d *Doc) acceptDisk(text string, saved [sha256.Size]byte, info os.FileInfo) {
	d.text, d.saved, d.disk, d.size = text, saved, info, int64(len(text))
	d.stale = false
	d.Edited, d.Conflict, d.deferred = false, false, false
}

// read loads a document's file into it.
func (d *Doc) read() error {
	text, saved, info, err := readDocument(d.Path)
	if err != nil {
		return err
	}
	d.acceptDisk(text, saved, info)
	return nil
}

func (d *Doc) load() error {
	if !d.deferred {
		return nil
	}
	if d.Path != "" {
		return d.read()
	}
	b, err := os.ReadFile(d.draft)
	if err != nil {
		return err
	}
	d.text, d.Edited, d.deferred = string(b), len(b) != 0, false
	return nil
}

// Open opens the document of a file, or returns the one that is open.
func (s *Store) Open(path string) (Doc, error) {
	return s.open(path, false)
}

// openDeferred restores a session tab without reading its file's contents.
func (s *Store) openDeferred(path string) (Doc, error) {
	return s.open(path, true)
}

func (s *Store) open(path string, deferred bool) (Doc, error) {
	path, _ = filepath.Abs(path)
	path = canon(path)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, d := range s.docs {
		if d.owns(path) {
			if !deferred {
				if err := d.load(); err != nil {
					return Doc{}, err
				}
			}
			return *d, nil
		}
	}
	d := &Doc{Path: path, Name: filepath.Base(path), deferred: deferred}
	if deferred {
		if err := checkDocument(path); err != nil {
			return Doc{}, err
		}
	} else if err := d.read(); err != nil {
		return Doc{}, err
	}
	return *s.add(d), nil
}

// Set replaces a document's text, as the user types.
func (s *Store) Set(id int, text string, revision int) (Doc, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.get(id)
	if err != nil {
		return Doc{}, err
	}
	if err := d.load(); err != nil {
		return Doc{}, err
	}
	if d.text == text {
		return *d, nil
	}
	d.text = text
	if d.Path == "" {
		d.Edited = text != ""
		d.disk = nil // text changed since the last draft write
	} else {
		// In a conflict the previous saved bytes may no longer exist.
		// Only a comparison with the actual file can mark the text clean.
		d.Edited = d.Conflict || int64(len(text)) != d.size || sha256.Sum256([]byte(text)) != d.saved
		// A keystroke can arrive after Check read a newer file, but before
		// the editor accepted that reload. Keep both versions in this case.
		if d.Edited && revision != d.Revision {
			d.Conflict, d.stale = true, true
		}
	}
	return *d, nil
}

func (d *Doc) sameSnapshot(info os.FileInfo) bool {
	return d.disk != nil && os.SameFile(d.disk, info) && info.Size() == d.disk.Size() && info.ModTime().Equal(d.disk.ModTime())
}

func (d *Doc) changedSince(info os.FileInfo, err error) bool {
	if err != nil {
		return true
	}
	if !info.Mode().IsRegular() || (info.Size() != d.size && info.Size() != int64(len(d.text))) {
		return true
	}
	// Metadata is a useful shortcut on focus, but an editor or sync tool
	// can preserve both size and mtime. Verify the bytes before replacing.
	f, err := os.Open(d.Path)
	if err != nil {
		return true
	}
	defer f.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, io.LimitReader(f, info.Size()+1)); err != nil {
		return true
	}
	sum := [sha256.Size]byte(hash.Sum(nil))
	// Both editors may have made the very same edit, or the original
	// file may have reappeared. Neither requires rewriting it.
	if d.Edited && (sum != d.saved || d.Conflict) && info.Size() == int64(len(d.text)) && sum == sha256.Sum256([]byte(d.text)) {
		d.acceptDisk(d.text, sum, info)
		return false
	}
	if sum != d.saved {
		return true
	}
	// An external edit was undone. Edits arriving from a stale page still
	// require confirmation even though the last disk snapshot matches.
	d.disk, d.Conflict = info, d.stale
	return false
}

// Save writes a document's text to its file, or to its draft while it is
// untitled. A file changed by another app is left alone, unless force
// says the document's text is the one to keep.
func (s *Store) Save(id int, force bool) (Doc, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.get(id)
	if err != nil {
		return Doc{}, err
	}
	return d.save(force)
}

func (d *Doc) save(force bool) (Doc, error) {
	if d.deferred {
		if !force {
			return *d, nil
		}
		if err := d.load(); err != nil {
			return *d, err
		}
	}
	if d.Path == "" {
		if d.text == "" {
			if err := os.Remove(d.draft); err != nil && !errors.Is(err, os.ErrNotExist) {
				return *d, err
			}
			return *d, nil
		}
		if !force && d.disk != nil {
			if info, err := os.Stat(d.draft); err == nil && d.sameSnapshot(info) {
				return *d, nil
			}
		}
		if err := os.MkdirAll(filepath.Dir(d.draft), 0o755); err != nil {
			return *d, err
		}
		if err := writeFile(d.draft, d.text); err != nil {
			return *d, err
		}
		d.disk, _ = os.Stat(d.draft)
		return *d, nil
	}
	if !force {
		info, err := os.Stat(d.Path)
		if err != nil || !info.Mode().IsRegular() || d.Edited && (d.changedSince(info, nil) || d.Conflict) {
			d.Edited, d.Conflict = true, true
			return *d, errConflict
		}
		if !d.Edited {
			d.Conflict = false
			return *d, nil
		}
	}
	err := d.write(d.Path)
	return *d, err
}

func (d *Doc) write(path string) error {
	if err := writeFile(path, d.text); err != nil {
		return err
	}
	d.Path, d.Name = path, filepath.Base(path)
	info, _ := os.Stat(path)
	d.acceptDisk(d.text, sha256.Sum256([]byte(d.text)), info)
	return nil
}

// SaveAs writes a document to another file, which is its file from then
// on; an untitled document's draft is done with.
func (s *Store) SaveAs(id int, path string) (Doc, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.get(id)
	if err != nil {
		return Doc{}, err
	}
	path, err = filepath.Abs(path)
	if err != nil {
		return *d, err
	}
	path = canon(path)
	if sameDocumentPath(d.Path, path) {
		return d.save(false)
	}
	for _, o := range s.docs {
		if o != d && o.owns(path) {
			return *d, errors.New(locales.FileAlreadyOpen())
		}
	}
	if err := d.load(); err != nil {
		return *d, err
	}
	if err := d.write(path); err != nil {
		return *d, err
	}
	if d.draft != "" {
		if !sameDocumentPath(canon(d.draft), path) {
			os.Remove(d.draft)
		}
		d.draft = ""
	}
	return *d, nil
}

// Check looks at a document's file for changes by other apps. A document
// without unsaved text takes the file's text, and reloaded says so; one
// with unsaved text is in conflict.
func (s *Store) Check(id int) (doc Doc, reloaded bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.docs[id]
	if d == nil {
		return Doc{}, false
	}
	if d.Path == "" || d.deferred {
		return *d, false
	}
	info, err := os.Stat(d.Path)
	if err == nil && !d.Conflict && d.sameSnapshot(info) {
		return *d, false
	}
	if d.Edited || d.size > maxDoc {
		if !d.changedSince(info, err) {
			return *d, false
		}
		if d.Edited {
			d.Conflict = true
			return *d, false
		}
	}
	if err != nil { // what the user has is now all there is
		d.Edited, d.Conflict = true, true
		return *d, false
	}
	text, saved, info, err := readDocument(d.Path)
	if err != nil {
		d.Edited, d.Conflict = true, true
		return *d, false
	}
	if saved == d.saved {
		d.disk = info
		return *d, false
	}
	d.acceptDisk(text, saved, info)
	d.Revision++
	return *d, true
}

// Revert reads a document's file again, giving up the unsaved text.
func (s *Store) Revert(id int) (Doc, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.get(id)
	if err != nil || d.Path == "" {
		return Doc{}, err
	}
	err = d.read()
	if err == nil {
		d.Revision++
	}
	return *d, err
}

// Close forgets a document. Its draft goes with it, unless it is kept to
// open the document again next time.
func (s *Store) Close(id int, keepDraft bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if d := s.docs[id]; d != nil && d.draft != "" && !keepDraft {
		os.Remove(d.draft)
	}
	delete(s.docs, id)
}

// canon is a path as documents know theirs: symlinks resolved, for a path
// that is gone by now as far as its folder goes.
func canon(path string) string {
	if real, err := filepath.EvalSymlinks(path); err == nil {
		return real
	}
	if dir, err := filepath.EvalSymlinks(filepath.Dir(path)); err == nil {
		return filepath.Join(dir, filepath.Base(path))
	}
	return path
}

// EvalSymlinks preserves user-supplied casing on macOS. Ask the volume
// only for case variants, since two such names may also be distinct files.
func sameDocumentPath(a, b string) bool {
	if a == b {
		return true
	}
	if !strings.EqualFold(a, b) {
		return false
	}
	x, err := os.Stat(a)
	if err != nil {
		return false
	}
	y, err := os.Stat(b)
	return err == nil && os.SameFile(x, y)
}

// documentSuffix returns the part below dir, including its leading separator.
// Check case aliases while the original directory still exists.
func documentSuffix(dir, path string) (string, bool) {
	sep := string(filepath.Separator)
	if path == dir || strings.HasPrefix(path, strings.TrimSuffix(dir, sep)+sep) {
		return path[len(dir):], true
	}
	prefix := path
	for range strings.Count(path, sep) - strings.Count(dir, sep) {
		prefix = prefix[:strings.LastIndex(prefix, sep)]
	}
	return path[len(prefix):], sameDocumentPath(dir, prefix)
}

func under(dir, path string) bool {
	_, ok := documentSuffix(dir, path)
	return ok
}

// Under returns the documents whose files are a file or in a folder.
func (s *Store) Under(path string) []int {
	path = canon(path)
	s.mu.Lock()
	defer s.mu.Unlock()
	var ids []int
	for id, d := range s.docs {
		if d.Path != "" && under(path, d.Path) {
			ids = append(ids, id)
		}
	}
	return ids
}

// Rename holds the store lock across the move so an autosave cannot use
// the old path, and a missing open file retains its place in the store.
func (s *Store) Rename(path, next string) ([]int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	original, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if target, err := os.Lstat(next); err == nil {
		if !strings.EqualFold(next, path) || !os.SameFile(original, target) {
			return nil, errors.New(locales.NameTaken(filepath.Base(next)))
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	// Renaming a symlink moves only the entry, never its target.
	source := filepath.Join(canon(filepath.Dir(path)), filepath.Base(path))
	targetPath := filepath.Join(canon(filepath.Dir(next)), filepath.Base(next))
	moves := make(map[int]string)
	for id, d := range s.docs {
		path := d.Path
		if path == "" {
			path = canon(d.draft)
		}
		if suffix, ok := documentSuffix(source, path); ok && original.Mode()&os.ModeSymlink == 0 {
			moves[id] = targetPath + suffix
		} else if under(targetPath, path) {
			return nil, errors.New(locales.FileAlreadyOpen())
		}
	}
	if err := os.Rename(path, next); err != nil {
		return nil, err
	}
	var ids []int
	for id, dest := range moves {
		d := s.docs[id]
		if d.Path == "" {
			d.draft = dest
		} else {
			d.Path, d.Name = dest, filepath.Base(dest)
		}
		ids = append(ids, id)
	}
	return ids, nil
}

// writeFile replaces a file's content in one step: a crash or a full disk
// leaves the old file whole. The file keeps its permissions.
func writeFile(path, text string) error {
	mode := os.FileMode(0o644)
	if info, err := os.Stat(path); err == nil {
		mode = info.Mode().Perm()
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".rockshin-*.tmp")
	if err != nil {
		return err
	}
	_, err = tmp.WriteString(text)
	if err == nil {
		err = tmp.Sync()
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Chmod(tmp.Name(), mode)
	}
	if err == nil {
		err = os.Rename(tmp.Name(), path)
	}
	if err != nil {
		os.Remove(tmp.Name())
	}
	return err
}

// A session is the tabs of every window, which the next run opens again.
type session struct {
	Windows []sessionWindow `json:"windows"`
}
type sessionWindow struct {
	Tabs   []sessionTab `json:"tabs"`
	Active int          `json:"active"` // index into Tabs
}
type sessionTab struct {
	Path  string `json:"path,omitempty"`
	Draft string `json:"draft,omitempty"`
	Name  string `json:"name,omitempty"`
}

func (s *Store) sessionTab(id int) (sessionTab, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.docs[id]
	if d == nil || (d.Path == "" && !d.Edited) {
		return sessionTab{}, false // an empty untitled document is not worth bringing back
	}
	if d.Path != "" {
		return sessionTab{Path: d.Path}, true
	}
	return sessionTab{Draft: d.draft, Name: d.Name}, true
}

func readSession(file string) session {
	var s session
	if b, err := os.ReadFile(file); err == nil {
		json.Unmarshal(b, &s)
	}
	return s
}

func writeSession(file string, s session) error {
	b, _ := json.MarshalIndent(s, "", "  ")
	// Restoring a window or saving an edit can leave the session unchanged.
	if old, err := os.ReadFile(file); err == nil && bytes.Equal(old, b) {
		return nil
	}
	return writeFile(file, string(b))
}
