package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"html"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/egoist/mygo"
	"github.com/rickyshin93/rockshin-md/locales"
)

const maxImage = 64 << 20

var imageExts = map[string]bool{
	".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".webp": true,
	".svg": true, ".avif": true, ".bmp": true, ".ico": true, ".heic": true, ".tiff": true,
}

func isImage(path string) bool { return imageExts[strings.ToLower(filepath.Ext(path))] }

// serveImage serves img://localhost/<absolute path>: the local images a
// document refers to, and nothing but images.
func serveImage(w http.ResponseWriter, r *http.Request) {
	if !isImage(r.URL.Path) {
		http.Error(w, "not an image", http.StatusForbidden)
		return
	}
	path := filepath.FromSlash(r.URL.Path)
	if drivePath := strings.TrimPrefix(r.URL.Path, "/"); filepath.VolumeName(drivePath) != "" {
		path = filepath.FromSlash(drivePath)
	}
	http.ServeFile(w, r, path)
}

// storeImage writes an image into dir/sub under a name made of its own
// and its content's hash, so the same image is stored once, and returns
// the path a document in dir refers to it by.
func storeImage(dir, sub, name string, data []byte) (string, error) {
	if len(data) > maxImage {
		return "", errors.New(locales.ImageTooLarge())
	}
	ext := strings.ToLower(filepath.Ext(name))
	if !imageExts[ext] {
		return "", errors.New(locales.ImageFormatUnsupported(name))
	}
	base := strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' || r == '_' {
			return r
		}
		return '-'
	}, strings.TrimSuffix(filepath.Base(name), filepath.Ext(name)))
	if base = strings.Trim(base, "-"); base == "" {
		base = "image"
	}
	// Leave room for the hash, a possible duplicate number and the extension.
	for i := range base {
		if i >= 225 {
			base = base[:i]
			break
		}
	}
	sum := sha256.Sum256(data)
	stem := base + "-" + hex.EncodeToString(sum[:4])
	if err := os.MkdirAll(filepath.Join(dir, sub), 0o755); err != nil {
		return "", err
	}
	for n := 1; ; n++ {
		file := stem + ext
		if n > 1 {
			file = fmt.Sprintf("%s-%d%s", stem, n, ext)
		}
		rel := filepath.Join(sub, file)
		path := filepath.Join(dir, rel)
		f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if errors.Is(err, os.ErrExist) {
			// A previously pasted image may have been edited in place.
			info, err := os.Lstat(path)
			if err != nil {
				return "", err
			}
			if !info.Mode().IsRegular() || info.Size() != int64(len(data)) {
				continue
			}
			existing, err := os.ReadFile(path)
			if err != nil {
				return "", err
			}
			if !bytes.Equal(existing, data) {
				continue
			}
		} else if err != nil {
			return "", err
		} else {
			_, err = f.Write(data)
			if err := errors.Join(err, f.Close()); err != nil {
				os.Remove(path)
				return "", err
			}
		}
		return filepath.ToSlash(rel), nil
	}
}

// dir is the folder of a document, which its images are stored under.
func (h *Host) dir(id int) (string, error) {
	if d, ok := h.store.Get(id); ok && d.Path != "" {
		return filepath.Dir(d.Path), nil
	}
	return "", errors.New(locales.SaveBeforeImages())
}

// SaveImage stores a pasted image next to a document and returns its path
// relative to the document.
func (h *Host) SaveImage(id int, name string, data []byte) (string, error) {
	dir, err := h.dir(id)
	if err != nil {
		return "", err
	}
	return storeImage(dir, h.GetSettings().ImageDir, name, data)
}

// ImportImage makes an image file usable by a document: one already under
// the document's folder is referred to in place, any other is copied into
// assets.
func (h *Host) ImportImage(id int, path string) (string, error) {
	dir, err := h.dir(id)
	if err != nil {
		return "", err
	}
	return importImage(dir, h.GetSettings().ImageDir, path)
}

func importImage(dir, sub, path string) (string, error) {
	if !isImage(path) {
		return "", errors.New(locales.ImageFormatUnsupported(filepath.Base(path)))
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if info.Size() > maxImage {
		return "", errors.New(locales.ImageTooLarge())
	}
	if !info.Mode().IsRegular() {
		return "", &os.PathError{Op: "open", Path: path, Err: os.ErrInvalid}
	}
	if rel, err := filepath.Rel(dir, path); err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return filepath.ToSlash(rel), nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return storeImage(dir, sub, filepath.Base(path), data)
}

// PickImages asks for image files to insert into a document.
func (h *Host) PickImages(ctx context.Context) ([]string, error) {
	return mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: mygo.CallerWindow(ctx), Multiple: true,
		Filters: []mygo.FileFilter{{Name: locales.Images(), MIMETypes: []string{"image/*"}}},
	})
}

// local returns the file of an image a document refers to by a path, "" for one on the web.
func (h *Host) local(id int, src string) string {
	if strings.Contains(src, "://") || strings.HasPrefix(src, "data:") {
		return ""
	}
	if !filepath.IsAbs(src) {
		dir, err := h.dir(id)
		if err != nil {
			return ""
		}
		src = filepath.Join(dir, src)
	}
	return src
}

// CopyImage puts an image file of a document on the clipboard.
func (h *Host) CopyImage(id int, src string) error {
	f, err := os.Open(h.local(id, src))
	if err != nil {
		return errors.New(locales.CopyLocalImagesOnly())
	}
	defer f.Close()
	img, _, err := image.Decode(f)
	if err != nil {
		return errors.New(locales.CopyUnsupportedImage())
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		return err
	}
	return mygo.Clipboard.WriteImage(buf.Bytes())
}

// CopyText puts text on the clipboard.
func (h *Host) CopyText(text string) { mygo.Clipboard.WriteText(text) }

// RevealImage shows an image file of a document in Finder.
func (h *Host) RevealImage(id int, src string) {
	if path := h.local(id, src); path != "" {
		mygo.Shell.ShowItemInFolder(path)
	}
}

var encodedBytes = regexp.MustCompile(`(?:%[0-9a-fA-F]{2})+`)
var escapedPunctuation = regexp.MustCompile(`\\([[:punct:]])`)

// unreferenced checks every document, even beyond the quick-open result limit.
// An incomplete scan cannot prove that any remaining image is unused.
func unreferenced(dir, sub string, open []string, only string) ([]string, error) {
	items, err := os.ReadDir(filepath.Join(dir, sub))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var unused []string
	for _, item := range items {
		name := item.Name()
		if !item.IsDir() && isImage(name) && (only == "" || filepath.Join(dir, sub, name) == only) {
			unused = append(unused, name)
		}
	}
	if len(unused) == 0 {
		return nil, nil
	}
	consider := func(text string) {
		// Prefer keeping an ambiguous reference on case-insensitive volumes.
		decoded := html.UnescapeString(text)
		if strings.Contains(decoded, "\\") {
			decoded = escapedPunctuation.ReplaceAllString(decoded, "$1")
		}
		if strings.Contains(decoded, "%") {
			// Decode only valid runs so unrelated prose like "50%" does not
			// prevent decoding a URL elsewhere in the document.
			decoded = encodedBytes.ReplaceAllStringFunc(decoded, func(run string) string {
				value, _ := url.PathUnescape(run)
				return value
			})
		}
		if decoded == text {
			decoded = ""
		}
		text, decoded = strings.ToLower(text), strings.ToLower(decoded)
		unused = slices.DeleteFunc(unused, func(name string) bool {
			name = strings.ToLower(name)
			return strings.Contains(text, name) || strings.Contains(decoded, name)
		})
	}
	for _, text := range open {
		consider(text)
	}
	if len(unused) != 0 {
		var readErr error
		err := walkDocs(dir, true, func(path string) bool {
			b, err := os.ReadFile(path)
			if err != nil {
				readErr = err
				return false
			}
			consider(string(b))
			return len(unused) != 0
		})
		if err != nil || readErr != nil {
			return nil, errors.Join(err, readErr)
		}
	}
	for i, name := range unused {
		unused[i] = filepath.Join(dir, sub, name)
	}
	return unused, nil
}

// CleanImages moves to the Trash the images of a document's images
// folder that no document beside it uses any more, and returns how many.
// With only, the path of one image as the document wrote it, that image
// alone goes, without asking: the user just deleted it from the document.
func (h *Host) CleanImages(ctx context.Context, id int, only string) (int, error) {
	dir, err := h.dir(id)
	if err != nil {
		return 0, err
	}
	var open []string
	for _, other := range h.store.Under(dir) {
		text, err := h.store.Text(other)
		if err != nil {
			return 0, err
		}
		open = append(open, text)
	}
	sub := h.GetSettings().ImageDir
	if only != "" {
		only = filepath.Join(dir, filepath.FromSlash(only))
	}
	files, err := unreferenced(dir, sub, open, only)
	if err != nil {
		return 0, err
	}
	if only == "" && len(files) > 0 {
		res, err := mygo.Dialog.Message(mygo.MessageOptions{
			Parent: mygo.CallerWindow(ctx), Type: mygo.MessageWarning,
			Message: locales.UnusedImages(len(files), sub),
			Detail:  locales.UnusedImagesDetail(),
			Buttons: []string{locales.Trash(), locales.Cancel()}, CancelButton: 1, DestructiveButtons: []int{0},
		})
		if err != nil || res.Button != 0 {
			return 0, err
		}
	}
	for _, f := range files {
		if err := mygo.Shell.TrashItem(f); err != nil {
			return 0, err
		}
	}
	return len(files), nil
}

// Entry is a document returned by quick open.
type Entry struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

// DirectoryEntry is a folder or document within the listed directory.
type DirectoryEntry struct {
	Name string `json:"name"`
	Dir  bool   `json:"dir,omitzero"`
}

// DirectoryListing omits unchanged entries when the supplied version matches.
type DirectoryListing struct {
	Version string           `json:"version"`
	Prefix  string           `json:"prefix,omitempty"` // Joined with a name to make the file's path.
	Entries []DirectoryEntry `json:"entries"`
}

const maxEntries = 2000

type fileTreeEntry struct {
	DirectoryEntry
	key string
}

func compareFileTreeEntries(a, b fileTreeEntry) int {
	if a.Dir != b.Dir {
		if a.Dir {
			return -1
		}
		return 1
	}
	if order := strings.Compare(a.key, b.key); order != 0 {
		return order
	}
	return strings.Compare(a.Name, b.Name)
}

// Roll the greatest retained entry back to the root of the max heap.
func siftFileTreeEntry(entries []fileTreeEntry, root int) {
	entry := entries[root]
	for child := root*2 + 1; child < len(entries); child = root*2 + 1 {
		if next := child + 1; next < len(entries) && compareFileTreeEntries(entries[child], entries[next]) < 0 {
			child = next
		}
		if compareFileTreeEntries(entry, entries[child]) >= 0 {
			break
		}
		entries[root] = entries[child]
		root = child
	}
	entries[root] = entry
}

// listDir lists the folders and documents of a folder, folders first,
// without what is hidden.
func listDir(dir, known string) (DirectoryListing, error) {
	f, err := os.Open(dir)
	if err != nil {
		return DirectoryListing{}, err
	}
	defer f.Close()
	var entries []fileTreeEntry
	var capped bool
	for {
		items, err := f.ReadDir(maxEntries)
		if err != nil && err != io.EOF {
			return DirectoryListing{}, err
		}
		if entries == nil {
			entries = make([]fileTreeEntry, 0, len(items))
		}
		for _, item := range items {
			name := item.Name()
			if strings.HasPrefix(name, ".") {
				continue
			}
			isDir := item.IsDir()
			if item.Type()&os.ModeSymlink != 0 {
				info, err := os.Stat(filepath.Join(dir, name))
				isDir = err == nil && info.IsDir()
			}
			if !isDir && !isDocumentName(name) {
				continue
			}
			entry := fileTreeEntry{DirectoryEntry{Name: name, Dir: isDir}, strings.ToLower(name)}
			if len(entries) < maxEntries {
				entries = append(entries, entry)
				continue
			}
			// Only folders larger than the visible limit need a heap.
			if !capped {
				for root := len(entries)/2 - 1; root >= 0; root-- {
					siftFileTreeEntry(entries, root)
				}
				capped = true
			}
			if compareFileTreeEntries(entry, entries[0]) < 0 {
				entries[0] = entry
				siftFileTreeEntry(entries, 0)
			}
		}
		if err == io.EOF {
			break
		}
	}
	slices.SortFunc(entries, compareFileTreeEntries)
	// Keep the host platform's path joining rules, and send the directory only once.
	prefix := directoryPrefix(dir)
	hash := sha256.New()
	var kind [2]byte // A zero byte marks the end of the filename, followed by its kind.
	hash.Write([]byte(prefix))
	hash.Write(kind[:1])
	for _, entry := range entries {
		kind[1] = 0
		if entry.Dir {
			kind[1] = 1
		}
		hash.Write([]byte(entry.Name))
		hash.Write(kind[:])
	}
	version := hex.EncodeToString(hash.Sum(nil))
	if version == known {
		return DirectoryListing{Version: version, Entries: []DirectoryEntry{}}, nil
	}
	out := make([]DirectoryEntry, len(entries))
	for i, entry := range entries {
		out[i] = entry.DirectoryEntry
	}
	return DirectoryListing{Version: version, Prefix: prefix, Entries: out}, nil
}

// ListDir lists a folder for the file tree, using its last rendered version.
func (h *Host) ListDir(dir, known string) (DirectoryListing, error) { return listDir(dir, known) }

// ChooseFolder asks for the folder the file tree shows, "" when canceled.
func (h *Host) ChooseFolder(ctx context.Context) (string, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: mygo.CallerWindow(ctx), Directory: true})
	if err != nil || len(paths) == 0 {
		return "", err
	}
	return paths[0], nil
}

// ExportPDF asks where to save the page as a PDF, named after a document,
// and writes it there; the page shows its print layout by then. It
// returns the file, or "" when the user canceled.
func (h *Host) ExportPDF(ctx context.Context, id int) (string, error) {
	win := mygo.CallerWindow(ctx)
	name := locales.Untitled() + ".pdf"
	if d, ok := h.store.Get(id); ok {
		name = strings.TrimSuffix(d.Name, filepath.Ext(d.Name)) + ".pdf"
		if d.Path != "" {
			name = filepath.Join(filepath.Dir(d.Path), name)
		}
	}
	path, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent: win, DefaultPath: name,
		Filters: []mygo.FileFilter{{Name: "PDF", Extensions: []string{"pdf"}}},
	})
	if err != nil || path == "" {
		return "", err
	}
	return path, writePDF(win, path)
}

func writePDF(win *mygo.Window, path string) error {
	pdf, err := win.Page().PrintToPDF(mygo.PDFOptions{
		PageSize: mygo.PageA4, Background: true,
		Margins: &mygo.Margins{Top: 0.7, Right: 0.75, Bottom: 0.7, Left: 0.75},
	})
	if err != nil {
		return err
	}
	return os.WriteFile(path, pdf, 0o644)
}

// Print shows the print dialog of the window's page.
func (h *Host) Print(ctx context.Context) { mygo.CallerWindow(ctx).Page().Print() }

// Reveal shows a file in Finder.
func (h *Host) Reveal(path string) { mygo.Shell.ShowItemInFolder(path) }

// OpenLink opens a web or mail link in the system's app for it.
func (h *Host) OpenLink(url string) error {
	if !strings.HasPrefix(url, "http://") && !strings.HasPrefix(url, "https://") && !strings.HasPrefix(url, "mailto:") {
		return errors.New(locales.UnsupportedLink())
	}
	return mygo.Shell.OpenExternal(url)
}
