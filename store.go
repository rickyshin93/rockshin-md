package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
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

	text     string
	saved    [sha256.Size]byte // of the file's content, as last read or written
	mtime    time.Time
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
	d := &Doc{Name: name, draft: draft}
	if draft == "" {
		d.draft = filepath.Join(s.dir, fmt.Sprintf("%d.md", time.Now().UnixNano()))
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

func documentInfo(path string) (os.FileInfo, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if info.Size() > maxDoc {
		return nil, errors.New(locales.DocumentTooLarge())
	}
	return info, nil
}

func readDocument(path string) (string, [sha256.Size]byte, time.Time, error) {
	var saved [sha256.Size]byte
	f, err := os.Open(path)
	if err != nil {
		return "", saved, time.Time{}, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return "", saved, time.Time{}, err
	}
	if info.Size() > maxDoc {
		return "", saved, time.Time{}, errors.New(locales.DocumentTooLarge())
	}
	data := bytes.NewBuffer(make([]byte, 0, int(info.Size())+bytes.MinRead))
	if _, err := data.ReadFrom(io.LimitReader(f, maxDoc+1)); err != nil {
		return "", saved, time.Time{}, err
	}
	if data.Len() > maxDoc {
		return "", saved, time.Time{}, errors.New(locales.DocumentTooLarge())
	}
	b := data.Bytes()
	saved = sha256.Sum256(b)
	// Small documents do not need to keep the buffer's spare capacity.
	if len(b) < bytes.MinRead {
		return string(b), saved, info.ModTime(), nil
	}
	// This buffer is never reused or exposed as bytes. Its contents become the immutable document text.
	return unsafe.String(unsafe.SliceData(b), len(b)), saved, info.ModTime(), nil
}

func (d *Doc) acceptDisk(text string, saved [sha256.Size]byte, mtime time.Time) {
	d.text, d.saved, d.mtime, d.size = text, saved, mtime, int64(len(text))
	d.Edited, d.Conflict, d.deferred = false, false, false
}

// read loads a document's file into it.
func (d *Doc) read() error {
	text, saved, mtime, err := readDocument(d.Path)
	if err != nil {
		return err
	}
	d.acceptDisk(text, saved, mtime)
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
		if d.Path == path {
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
		info, err := documentInfo(path)
		if err != nil {
			return Doc{}, err
		}
		if !info.Mode().IsRegular() {
			return Doc{}, &os.PathError{Op: "open", Path: path, Err: os.ErrInvalid}
		}
	} else if err := d.read(); err != nil {
		return Doc{}, err
	}
	return *s.add(d), nil
}

// Set replaces a document's text, as the user types.
func (s *Store) Set(id int, text string) (Doc, error) {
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
		d.mtime = time.Time{} // text changed since the last draft write
	} else {
		d.Edited = int64(len(text)) != d.size || sha256.Sum256([]byte(text)) != d.saved
	}
	return *d, nil
}

// changed reports whether the document's file is not what the document
// last read or wrote: other content, or gone.
func (d *Doc) changed() bool {
	info, err := os.Stat(d.Path)
	return d.changedSince(info, err)
}

func (d *Doc) changedSince(info os.FileInfo, err error) bool {
	if err != nil {
		return true
	}
	if info.Size() != d.size {
		return true
	}
	if info.ModTime().Equal(d.mtime) {
		return false
	}
	b, err := os.ReadFile(d.Path)
	if err != nil || sha256.Sum256(b) != d.saved {
		return true
	}
	d.mtime, d.size = info.ModTime(), info.Size() // touched, not changed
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
		if !force && !d.mtime.IsZero() {
			if info, err := os.Stat(d.draft); err == nil && info.Mode().IsRegular() && info.Size() == int64(len(d.text)) && info.ModTime().Equal(d.mtime) {
				return *d, nil
			}
		}
		if err := os.MkdirAll(filepath.Dir(d.draft), 0o755); err != nil {
			return *d, err
		}
		if err := writeFile(d.draft, d.text); err != nil {
			return *d, err
		}
		if info, err := os.Stat(d.draft); err == nil {
			d.mtime = info.ModTime()
		}
		return *d, nil
	}
	if !d.Edited && !force {
		d.Conflict = false
		return *d, nil
	}
	if !force && (d.Conflict || d.changed()) {
		d.Conflict = true
		return *d, errConflict
	}
	err = d.write(d.Path)
	return *d, err
}

func (d *Doc) write(path string) error {
	if err := writeFile(path, d.text); err != nil {
		return err
	}
	d.Path, d.Name = path, filepath.Base(path)
	d.saved, d.size = sha256.Sum256([]byte(d.text)), int64(len(d.text))
	if info, err := os.Stat(path); err == nil {
		d.mtime = info.ModTime()
	}
	d.Edited, d.Conflict = false, false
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
	path = canon(path) // as Open knows files, so that this one is not opened a second time
	for _, o := range s.docs {
		if o != d && o.Path == path {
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
		os.Remove(d.draft)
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
	if err == nil && info.Size() == d.size && info.ModTime().Equal(d.mtime) {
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
	text, saved, mtime, err := readDocument(d.Path)
	if err != nil {
		d.Edited, d.Conflict = true, true
		return *d, false
	}
	if saved == d.saved {
		d.mtime, d.size = mtime, int64(len(text))
		return *d, false
	}
	d.acceptDisk(text, saved, mtime)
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

// under reports whether path is dir or in it.
func under(dir, path string) bool {
	return path == dir || strings.HasPrefix(path, dir+string(filepath.Separator))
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

// Moved makes the documents of a file or folder that was renamed follow
// it, and returns them.
func (s *Store) Moved(from, to string) []int {
	from, to = canon(from), canon(to)
	s.mu.Lock()
	defer s.mu.Unlock()
	var ids []int
	for id, d := range s.docs {
		if d.Path != "" && under(from, d.Path) {
			d.Path = to + strings.TrimPrefix(d.Path, from)
			d.Name = filepath.Base(d.Path)
			ids = append(ids, id)
		}
	}
	return ids
}

// writeFile replaces a file's content in one step: a crash or a full disk
// leaves the old file whole. The file keeps its permissions.
func writeFile(path, text string) error {
	mode := os.FileMode(0o644)
	if info, err := os.Stat(path); err == nil {
		mode = info.Mode().Perm()
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*.tmp")
	if err != nil {
		return os.WriteFile(path, []byte(text), mode) // a folder we can't create files in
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
