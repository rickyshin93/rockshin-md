package main

import (
	"context"
	"errors"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"

	"github.com/rickyshin93/rockshin-md/internal/windowchrome"
	"github.com/rickyshin93/rockshin-md/locales"
)

// displayName localizes the existing draft labels without changing session files or named documents.
func displayName(doc Doc) string {
	if doc.Path == "" {
		return locales.Untitled() + strings.TrimPrefix(doc.Name, "未命名")
	}
	return doc.Name
}

// Jump accompanies the tab activation, including when another window owns it.
type Jump struct {
	Line   int    `json:"line,omitzero"`
	Anchor string `json:"anchor,omitzero"`
}

// TabState is what a window shows of its tabs.
type TabState struct {
	Jump   *Jump   `json:"jump,omitzero"`
	Tabs   []Doc   `json:"tabs"`
	Active int     `json:"active"`
	Text   *string `json:"text,omitzero"` // supplied with a newly opened active tab
}

type StartupState struct {
	Session  TabState `json:"session"`
	Settings Settings `json:"settings"`
	CSS      string   `json:"css"`
}

// Reloaded is a document whose text was read from its file again.
type Reloaded struct {
	ID       int    `json:"id"`
	Text     string `json:"text"`
	Revision int    `json:"revision"`
}

var (
	// Menu tells a window's page which menu command was chosen.
	Menu = mygo.NewEvent[string]("menu")
	// Tabs tells a window's page its tabs, whenever they or their documents change.
	Tabs = mygo.NewEvent[TabState]("tabs")
	// Reload gives a window's page the text of a document another app changed.
	Reload = mygo.NewEvent[Reloaded]("reload")
)

const autosaveDelay = 2 * time.Second

var docFilters = []mygo.FileFilter{{Name: "Markdown", Extensions: []string{"md", "markdown", "txt"}}}

type tabs struct {
	ids    []int
	active int
}

// Host is what the pages call: the tabs of their windows and the
// documents in them, saved as the user goes.
type Host struct {
	store             *Store
	sessionFile       string
	settingsFile      string
	cssFile           string
	quitting          atomic.Bool
	preparingQuit     atomic.Bool
	relaunchRequested atomic.Bool
	quit              func()
	relaunch          func()
	updates           *updateManager

	// tell orders what windows and the session file are told: each is a
	// snapshot, and a later one must not be overtaken by an earlier.
	tell         sync.Mutex
	saveSettings sync.Mutex

	mu       sync.Mutex
	settings Settings
	wins     map[*mygo.Window]*tabs
	order    []*mygo.Window
	timers   map[int]*time.Timer
}

func newHost(dataDir string) *Host {
	return &Host{
		store: newStore(filepath.Join(dataDir, "drafts")), sessionFile: filepath.Join(dataDir, "session.json"),
		settingsFile: filepath.Join(dataDir, "settings.json"), cssFile: filepath.Join(dataDir, "custom.css"),
		settings: loadSettings(filepath.Join(dataDir, "settings.json")),
		quit:     func() { mygo.App.Quit() },
		relaunch: func() { mygo.App.Relaunch() },
		wins:     map[*mygo.Window]*tabs{}, timers: map[int]*time.Timer{},
	}
}

func (h *Host) state(win *mygo.Window) TabState {
	h.mu.Lock()
	defer h.mu.Unlock()
	st := TabState{Tabs: []Doc{}}
	if t := h.wins[win]; t != nil {
		st.Active = t.active
		st.Tabs = make([]Doc, 0, len(t.ids))
		for _, id := range t.ids {
			if d, ok := h.store.Get(id); ok {
				st.Tabs = append(st.Tabs, d)
			}
		}
	}
	return st
}

// owner returns the window a document's tab is in.
func (h *Host) owner(id int) *mygo.Window {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.ownerLocked(id)
}

func (h *Host) ownerLocked(id int) *mygo.Window {
	for win, t := range h.wins {
		if slices.Contains(t.ids, id) {
			return win
		}
	}
	return nil
}

// changed tells a window its tabs again, and records the session.
func (h *Host) changed(win *mygo.Window) {
	h.emitTabs(win, TabState{})
	h.persist()
}

func (h *Host) emitTabs(win *mygo.Window, opened TabState) {
	if win != nil && !win.IsDestroyed() {
		h.tell.Lock()
		state := h.state(win)
		if state.Active == opened.Active {
			state.Text, state.Jump = opened.Text, opened.Jump
		}
		Tabs.Emit(win, state)
		h.tell.Unlock()
	}
}

// persist records the tabs of every window for the next run.
func (h *Host) persist() error {
	h.tell.Lock()
	defer h.tell.Unlock()
	h.mu.Lock()
	var s session
	for _, win := range h.order {
		t, w := h.wins[win], sessionWindow{}
		w.Tabs = make([]sessionTab, 0, len(t.ids))
		for _, id := range t.ids {
			if tab, ok := h.store.sessionTab(id); ok {
				if id == t.active {
					w.Active = len(w.Tabs)
				}
				w.Tabs = append(w.Tabs, tab)
			}
		}
		if len(w.Tabs) > 0 {
			if s.Windows == nil {
				s.Windows = make([]sessionWindow, 0, len(h.order))
			}
			s.Windows = append(s.Windows, w)
		}
	}
	h.mu.Unlock()
	return writeSession(h.sessionFile, s)
}

// newWindow opens a window on the given documents, or on a new untitled one.
func (h *Host) newWindow(ids []int, active int) *mygo.Window {
	win := newDocumentWindow()
	h.attachTabs(win, tabs{ids: ids, active: active})
	return win
}

func newDocumentWindow() *mygo.Window {
	win := mygo.NewWindow(mygo.WindowOptions{
		URL: "/", Width: 1080, Height: 780, MinWidth: 480, MinHeight: 320, StateKey: "main",
		// The window buttons, 16 px tall, sit on the middle line of the 40 px bar of tabs.
		TitleBarStyle: mygo.TitleBarHidden, TrafficLightPosition: &mygo.Point{X: 14, Y: 12},
		BackgroundColor: "light-dark(#ffffff, #1c1c1e)",
	})
	mygo.RunOnMain(func() { windowchrome.ResponsiveResize(win.NativeHandle()) })
	return win
}

func (h *Host) attachTabs(win *mygo.Window, t tabs) {
	if len(t.ids) == 0 {
		t.ids = []int{h.store.New().ID}
	}
	if !slices.Contains(t.ids, t.active) {
		t.active = t.ids[0]
	}
	h.mu.Lock()
	h.wins[win] = &t
	h.order = append(h.order, win)
	h.mu.Unlock()
	// The page has text Go hasn't seen yet for a moment after a keystroke: it sends it, then closes the window.
	win.OnClose(func(e *mygo.CloseEvent) {
		if !h.quitting.Load() {
			e.PreventDefault()
			Menu.Emit(win, "close-window")
		}
	})
}

func (h *Host) restoreWindow(w sessionWindow, loadActive bool) tabs {
	var restored tabs
	seen := make(map[int]bool)
	for i, tab := range w.Tabs {
		var doc Doc
		load := loadActive && i == w.Active
		if tab.Path != "" {
			open := h.store.openDeferred
			if load {
				open = h.store.Open
			}
			d, err := open(tab.Path)
			if err != nil {
				continue
			}
			doc = d
		} else if doc = h.store.restore(tab.Draft, tab.Name, !load); doc.Path == "" && !doc.Edited {
			h.store.Close(doc.ID, true)
			continue
		}
		if h.owner(doc.ID) != nil {
			continue
		}
		if !seen[doc.ID] {
			seen[doc.ID] = true
			restored.ids = append(restored.ids, doc.ID)
		}
		if i == w.Active {
			restored.active = doc.ID
		}
	}
	return restored
}

type restoredSession struct {
	first     tabs
	remaining []sessionWindow
	recent    []string
}

// Launch-time files go into the first window before the page asks for its
// active document. A previous active tab then restores like any background tab.
func (h *Host) prepareSession(windows []sessionWindow, paths []string) restoredSession {
	var restored restoredSession
	var requested []int
	for _, path := range paths {
		if doc, err := h.store.Open(path); err == nil {
			requested = append(requested, doc.ID)
			restored.recent = append(restored.recent, doc.Path)
		}
	}
	if len(windows) > 0 {
		restored.first = h.restoreWindow(windows[0], len(requested) == 0)
		restored.remaining = windows[1:]
	}
	if len(requested) > 0 && len(restored.first.ids) == 0 {
		restored.first.ids = append(restored.first.ids, h.store.New().ID)
	}
	for _, id := range requested {
		if !slices.Contains(restored.first.ids, id) {
			restored.first.ids = append(restored.first.ids, id)
		}
		restored.first.active = id
	}
	return restored
}

// reopen opens the windows and tabs of the last session, or a new window.
func (h *Host) reopen() {
	h.openSession(h.prepareSession(readSession(h.sessionFile).Windows, nil), nil)
}

func (h *Host) openSession(session restoredSession, first *mygo.Window) {
	opened := first != nil || len(session.first.ids) > 0
	if first != nil {
		h.attachTabs(first, session.first)
	} else if opened {
		h.newWindow(session.first.ids, session.first.active)
	}
	for _, w := range session.remaining {
		restored := h.restoreWindow(w, true)
		if len(restored.ids) > 0 {
			h.newWindow(restored.ids, restored.active)
			opened = true
		}
	}
	if !opened {
		h.newWindow(nil, 0)
	}
	h.persist()
}

// another opens one more window; the first one brings the last session back.
func (h *Host) another() {
	h.mu.Lock()
	none := len(h.wins) == 0
	h.mu.Unlock()
	if none {
		h.reopen()
	} else {
		h.newWindow(nil, 0)
		h.persist()
	}
}

// target is the window a file opened from outside goes to.
func (h *Host) target() *mygo.Window {
	h.mu.Lock()
	order := slices.Clone(h.order)
	h.mu.Unlock()
	if len(order) == 0 {
		h.reopen()
		return h.target()
	}
	for _, win := range order {
		if win.IsFocused() {
			return win
		}
	}
	return order[len(order)-1]
}

// show puts a document in a tab of the window and makes it the active
// one; a document that has a tab already is shown there.
func (h *Host) show(win *mygo.Window, doc Doc) {
	h.showAt(win, doc, nil)
}

// Choosing the owner and claiming an unowned tab must be one operation.
func (h *Host) selectTab(win *mygo.Window, doc Doc, jump *Jump) (*mygo.Window, TabState) {
	h.mu.Lock()
	defer h.mu.Unlock()
	opened := TabState{Active: doc.ID, Jump: jump}
	if at := h.ownerLocked(doc.ID); at != nil {
		win = at
		if opened.Jump == nil {
			// Explicitly activate an existing tab without moving its caret.
			opened.Jump = &Jump{}
		}
	} else if t := h.wins[win]; t != nil {
		t.ids = append(t.ids, doc.ID)
		opened.Text = &doc.text
	}
	if t := h.wins[win]; t != nil {
		t.active = doc.ID
	}
	return win, opened
}

func (h *Host) showAt(win *mygo.Window, doc Doc, jump *Jump) {
	win, opened := h.selectTab(win, doc, jump)
	if opened.Text == nil && win != nil {
		win.Focus()
	}
	h.emitTabs(win, opened)
	h.persist()
}

func (h *Host) open(win *mygo.Window, path string) error {
	return h.openAt(win, path, nil)
}

func (h *Host) openAt(win *mygo.Window, path string, jump *Jump) error {
	doc, err := h.store.Open(path)
	if err != nil {
		return err
	}
	if doc.Path != "" {
		mygo.App.AddRecentDocument(doc.Path)
	}
	h.showAt(win, doc, jump)
	return nil
}

// touch saves a document a moment after its last change. An untitled
// one is kept as a draft whether documents save themselves or not.
func (h *Host) touch(id int) {
	doc, _ := h.store.Get(id)
	h.mu.Lock()
	defer h.mu.Unlock()
	if !h.settings.Autosave && doc.Path != "" {
		return
	}
	if t := h.timers[id]; t != nil {
		t.Reset(autosaveDelay)
		return
	}
	h.timers[id] = time.AfterFunc(autosaveDelay, func() { h.autosave(id) })
}

// A pending timer can outlive a settings change or a draft's first Save As.
func (h *Host) autosave(id int) {
	doc, ok := h.store.Get(id)
	if ok && (doc.Path == "" || h.GetSettings().Autosave) {
		h.save(id, false)
	}
}

// save writes a document and tells its window what became of it.
func (h *Host) save(id int, force bool) error {
	before, ok := h.store.Get(id)
	if !ok {
		return nil
	}
	after, err := h.store.Save(id, force)
	if before.Edited != after.Edited || before.Conflict != after.Conflict {
		h.emitTabs(h.owner(id), TabState{})
	}
	return err
}

func (h *Host) saveAs(win *mygo.Window, id int) error {
	doc, ok := h.store.Get(id)
	if !ok {
		return nil
	}
	name := doc.Path
	if name == "" {
		name = displayName(doc) + ".md"
	}
	path, err := mygo.Dialog.Save(mygo.SaveDialogOptions{Parent: win, DefaultPath: name, Filters: docFilters})
	if err != nil {
		return err
	}
	if path == "" {
		return mygo.ErrCanceled
	}
	if doc, err = h.store.SaveAs(id, path); err != nil {
		if errors.Is(err, errConflict) {
			h.emitTabs(h.owner(id), TabState{})
		}
		return err
	}
	mygo.App.AddRecentDocument(doc.Path)
	h.changed(h.owner(id))
	return nil
}

// settle makes a document safe to close: saved, or given up by the user.
// It reports false when the user would rather keep it open. keep leaves
// untitled documents as drafts, for a window that opens again next time.
func (h *Host) settle(win *mygo.Window, id int, keep bool) bool {
	doc, ok := h.store.Get(id)
	if !ok {
		return true
	}
	ask := func(message, detail string, buttons ...string) int {
		res, err := mygo.Dialog.Message(mygo.MessageOptions{
			Parent: win, Type: mygo.MessageWarning, Message: message, Detail: detail,
			Buttons: buttons, DefaultButton: 0, CancelButton: 1, DestructiveButtons: []int{2},
		})
		if err != nil {
			mygo.Dialog.Error(locales.SaveFailed(displayName(doc)), err.Error())
			return 1
		}
		return res.Button
	}
	if doc.Path == "" {
		if keep {
			if _, err := h.store.Save(id, false); err != nil {
				mygo.Dialog.Error(locales.SaveFailed(displayName(doc)), err.Error())
				return false
			}
			return true
		}
		if !doc.Edited {
			return true
		}
		switch ask(locales.SaveUntitled(displayName(doc)), locales.SaveNewBeforeClosing(), locales.SavePrompt(), locales.Cancel(), locales.Discard()) {
		case 0:
			err := h.saveAs(win, id)
			if err != nil && !errors.Is(err, mygo.ErrCanceled) {
				mygo.Dialog.Error(locales.SaveFailed(displayName(doc)), err.Error())
			}
			return err == nil
		case 2:
			return true
		}
		return false
	}
	if doc.Edited && !h.GetSettings().Autosave {
		switch ask(locales.SaveEdited(displayName(doc)), locales.SaveBeforeClosing(), locales.Save(), locales.Cancel(), locales.Discard()) {
		case 2:
			return true
		case 1:
			return false
		}
	}
	err := h.save(id, false)
	if errors.Is(err, errConflict) {
		switch ask(locales.ConflictTitle(displayName(doc)), locales.ConflictSaveDetail(), locales.KeepMine(), locales.Cancel(), locales.DiscardChanges()) {
		case 0:
			err = h.save(id, true)
		case 2:
			return true
		default:
			return false
		}
	}
	if err != nil {
		mygo.Dialog.Error(locales.SaveFailed(displayName(doc)), err.Error())
	}
	return err == nil
}

// drop takes a window's tabs out of the host and its documents out of the store.
func (h *Host) drop(win *mygo.Window, keepDrafts bool) {
	h.mu.Lock()
	t := h.wins[win]
	delete(h.wins, win)
	h.order = slices.DeleteFunc(h.order, func(w *mygo.Window) bool { return w == win })
	h.mu.Unlock()
	if t != nil {
		for _, id := range t.ids {
			h.forget(id, keepDrafts)
		}
	}
}

// parentWindow anchors update alerts to an existing document window.
func (h *Host) parentWindow() *mygo.Window {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, win := range h.order {
		if win != nil && !win.IsDestroyed() {
			return win
		}
	}
	return nil
}

// requestRelaunch remembers the update relaunch while the asynchronous
// quit preparation runs. MyGo clears its own relaunch request when this
// first quit is prevented.
func (h *Host) requestRelaunch() {
	h.relaunchRequested.Store(true)
	h.relaunch()
}

func (h *Host) cancelRelaunch() {
	h.relaunchRequested.Store(false)
}

func (h *Host) finishQuit() {
	h.quitting.Store(true)
	if h.relaunchRequested.Load() {
		h.relaunch()
		return
	}
	h.quit()
}

func (h *Host) forget(id int, keepDraft bool) {
	h.mu.Lock()
	if t := h.timers[id]; t != nil {
		t.Stop()
		delete(h.timers, id)
	}
	h.mu.Unlock()
	h.store.Close(id, keepDraft)
}

// Eval waits for the promise, including edits still in the page's debounce timer.
func pushWindow(win *mygo.Window) error {
	_, err := win.Page().Eval("globalThis.__app?.push()")
	return err
}

// beforeQuit saves everything. The tabs open again next time, untitled
// ones from their drafts, so quitting asks nothing, except about what it
// can't decide: a document another app changed too, and, when documents
// don't save themselves, each one with changes.
func (h *Host) beforeQuit(e *mygo.QuitEvent) {
	if h.quitting.Load() {
		return // the user has answered: this is the quit that follows
	}
	h.mu.Lock()
	wins := slices.Clone(h.order)
	h.mu.Unlock()
	if len(wins) == 0 {
		return // Closing the last window already saved the session to reopen.
	}
	if e.SessionEnding {
		// The OS will not wait for asynchronous page calls or dialogs.
		for _, win := range wins {
			for _, doc := range h.state(win).Tabs {
				h.autosave(doc.ID)
			}
		}
		h.persist()
		return
	}
	e.PreventDefault()
	if !h.preparingQuit.CompareAndSwap(false, true) {
		return
	}
	go func() {
		defer h.preparingQuit.Store(false)
		for _, win := range wins {
			if err := pushWindow(win); err != nil {
				h.cancelRelaunch()
				mygo.Dialog.Error(locales.SaveFailed(win.Title()), err.Error())
				return
			}
			for _, doc := range h.state(win).Tabs {
				if !h.settle(win, doc.ID, true) {
					h.cancelRelaunch()
					h.show(win, doc)
					return
				}
			}
		}
		if err := h.persist(); err != nil {
			h.cancelRelaunch()
			mygo.Dialog.Error(locales.SaveFailed(filepath.Base(h.sessionFile)), err.Error())
			return
		}
		h.finishQuit()
	}()
}

// ---- What pages call ----

// Session returns the tabs of the window.
func (h *Host) Session(ctx context.Context) TabState { return h.state(mygo.CallerWindow(ctx)) }

// Startup returns what the page needs to display its first document in one call.
func (h *Host) Startup(ctx context.Context) (StartupState, error) {
	st := h.Session(ctx)
	text, err := h.Content(st.Active)
	st.Text = &text
	return StartupState{Session: st, Settings: h.GetSettings(), CSS: h.CustomCSS()}, err
}

// Content returns a document's text.
func (h *Host) Content(id int) (string, error) { return h.store.Text(id) }

// SetContent replaces a document's text, as the user types; it is saved a moment later.
func (h *Host) SetContent(id int, text string, revision int) (int, error) {
	before, _ := h.store.Get(id)
	after, err := h.store.Set(id, text, revision)
	if err != nil {
		return 0, err
	}
	h.touch(id)
	if before.Edited != after.Edited || before.Conflict != after.Conflict {
		win := h.owner(id)
		if after.Path == "" {
			h.changed(win) // Empty untitled tabs are absent from the session.
		} else {
			h.emitTabs(win, TabState{})
		}
	}
	return after.Revision, nil
}

// NewTab opens an untitled document in the window.
func (h *Host) NewTab(ctx context.Context) { h.show(mygo.CallerWindow(ctx), h.store.New()) }

// Activate records the tab the window shows.
func (h *Host) Activate(ctx context.Context, id int) {
	h.mu.Lock()
	t := h.wins[mygo.CallerWindow(ctx)]
	if t == nil || t.active == id || !slices.Contains(t.ids, id) {
		h.mu.Unlock()
		return
	}
	t.active = id
	h.mu.Unlock()
	h.persist()
}

// MoveTab puts a tab at another place in the window's row of tabs.
func (h *Host) MoveTab(ctx context.Context, id, index int) {
	win := mygo.CallerWindow(ctx)
	h.mu.Lock()
	if t := h.wins[win]; t != nil && slices.Contains(t.ids, id) {
		t.ids = slices.DeleteFunc(t.ids, func(i int) bool { return i == id })
		t.ids = slices.Insert(t.ids, max(0, min(index, len(t.ids))), id)
	}
	h.mu.Unlock()
	h.changed(win)
}

// OpenDialog asks which documents to open, and opens them in tabs.
func (h *Host) OpenDialog(ctx context.Context) error { return h.openDialog(mygo.CallerWindow(ctx)) }

func (h *Host) openDialog(win *mygo.Window) error {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: win, Multiple: true, Filters: docFilters})
	for _, path := range paths {
		err = errors.Join(err, h.open(win, path))
	}
	return err
}

// OpenPath opens a file in a tab of the window: one of the file tree, or dropped on it.
func (h *Host) OpenPath(ctx context.Context, path string) error {
	return h.open(mygo.CallerWindow(ctx), path)
}

// OpenAt opens a link or search result in the window that owns the document.
func (h *Host) OpenAt(ctx context.Context, path string, jump Jump) error {
	return h.openAt(mygo.CallerWindow(ctx), path, &jump)
}

// Save saves a document now; an untitled one asks where.
func (h *Host) Save(ctx context.Context, id int) error {
	if doc, ok := h.store.Get(id); ok && doc.Path == "" {
		return h.saveAs(mygo.CallerWindow(ctx), id)
	}
	return h.save(id, false)
}

// SaveAs asks for another file for a document, and saves it there.
func (h *Host) SaveAs(ctx context.Context, id int) error {
	return h.saveAs(mygo.CallerWindow(ctx), id)
}

// KeepMine saves a document over the changes another app made to its file.
func (h *Host) KeepMine(id int) error { return h.save(id, true) }

// Revert gives up a document's unsaved text for what its file has.
func (h *Host) Revert(ctx context.Context, id int) error {
	doc, err := h.store.Revert(id)
	if err != nil {
		return err
	}
	win := mygo.CallerWindow(ctx)
	Reload.Emit(win, Reloaded{ID: id, Text: doc.text, Revision: doc.Revision})
	h.emitTabs(win, TabState{})
	return nil
}

// Check looks at the files of the window's documents for changes by other
// apps, as the window gets the focus back.
func (h *Host) Check(ctx context.Context) {
	win := mygo.CallerWindow(ctx)
	changed := false
	for _, before := range h.state(win).Tabs {
		after, reloaded := h.store.Check(before.ID)
		if reloaded {
			Reload.Emit(win, Reloaded{ID: after.ID, Text: after.text, Revision: after.Revision})
		}
		changed = changed || before.Edited != after.Edited || before.Conflict != after.Conflict
	}
	if changed {
		h.emitTabs(win, TabState{})
	}
}

// Flush saves the window's documents now, as it loses the focus.
func (h *Host) Flush(ctx context.Context) {
	for _, doc := range h.state(mygo.CallerWindow(ctx)).Tabs {
		h.autosave(doc.ID)
	}
}

// CloseTab closes a tab, its document saved. The window goes with its last tab.
func (h *Host) CloseTab(ctx context.Context, id int) {
	if h.settle(mygo.CallerWindow(ctx), id, false) {
		h.removeTab(id)
	}
}

// removeTab takes a document out of its window and forgets it, as it is.
// Asked twice at once, as by two quick clicks, the second finds nothing to do.
func (h *Host) removeTab(id int) {
	h.mu.Lock()
	var win *mygo.Window
	var t *tabs
	i := -1
	for w, wt := range h.wins {
		if i = slices.Index(wt.ids, id); i >= 0 {
			win, t = w, wt
			break
		}
	}
	if t == nil {
		h.mu.Unlock()
		return
	}
	t.ids = slices.Delete(t.ids, i, i+1)
	if t.active == id && len(t.ids) > 0 {
		t.active = t.ids[min(i, len(t.ids)-1)]
	}
	empty := len(t.ids) == 0
	h.mu.Unlock()
	h.forget(id, false)
	if empty {
		h.drop(win, false)
		h.persist()
		win.Destroy()
		return
	}
	h.changed(win)
}

// CloseWindow closes the window, its documents saved. The last window's
// tabs are kept, drafts and all, and open again with the app.
func (h *Host) CloseWindow(ctx context.Context) {
	win := mygo.CallerWindow(ctx)
	h.mu.Lock()
	last := len(h.wins) == 1
	h.mu.Unlock()
	for _, doc := range h.state(win).Tabs {
		if !h.settle(win, doc.ID, last) {
			h.show(win, doc)
			return
		}
	}
	if last {
		if err := h.persist(); err != nil {
			mygo.Dialog.Error(locales.SaveFailed(filepath.Base(h.sessionFile)), err.Error())
			return
		}
	}
	h.drop(win, last)
	if !last {
		h.persist()
	}
	win.Destroy()
}

func (h *Host) keepRunning() {
	if runtime.GOOS != "darwin" {
		mygo.App.Quit()
	}
}
