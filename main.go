package main

import (
	_ "embed"
	"fmt"
	"log"
	"os"
	"sync"

	"github.com/egoist/mygo"
	_ "github.com/egoist/mygo/locales/zh-Hans"
	"github.com/egoist/mygo/plugins/updater"
	"github.com/rickyshin93/rockshin-md/locales"
)

// The updater uses the website's small PNG. The system icon is set in mygo.config.ts.
//
//go:embed website/assets/icon.png
var updateIcon []byte

func configure() *Host {
	dataDir, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		log.Fatal(err)
	}
	host := newHost(dataDir)
	mygo.Bind(host)
	mygo.Protocol.HandleFunc("img", serveImage)
	// Install only our localized menu once MyGo has resolved the app's language.
	mygo.App.SetMenu(nil)

	// Read the saved session while the operating system starts the app. Choose
	// which document to load once launch-time file events have arrived.
	read := sync.OnceValue(func() []sessionWindow { return readSession(host.sessionFile).Windows })
	if os.Getenv("MYGO_GENERATE") == "" {
		go read()
	}

	// Files opened from Finder, the Dock or the recent menu, also the ones the app starts with.
	var pending []string
	starting := true
	mygo.App.OnOpenFile(func(path string) {
		if starting {
			pending = append(pending, path)
			return
		}
		go func() {
			if win := host.target(); host.open(win, path) == nil {
				win.Focus()
			}
		}()
	})
	mygo.App.WhenReady(func() {
		windows := read()
		var paths []string
		if len(windows) <= 1 {
			paths, pending = pending, nil
		}
		prepared := make(chan restoredSession, 1)
		go func() { prepared <- host.prepareSession(windows, paths) }()
		setMenu(host)
		var first *mygo.Window
		if len(windows) <= 1 {
			// A single window is needed even when the saved tabs cannot be
			// loaded. Start WebKit while the document is being read.
			first = newDocumentWindow()
		}
		session := <-prepared
		host.openSession(session, first)
		for _, path := range session.recent {
			mygo.App.AddRecentDocument(path)
		}
		starting = false
		for _, path := range pending {
			host.open(host.target(), path)
		}
	})
	mygo.App.OnWindowAllClosed(host.keepRunning)
	mygo.App.OnActivate(func(hasVisibleWindows bool) {
		if !starting && !hasVisibleWindows {
			go host.target()
		}
	})
	mygo.App.OnBeforeQuit(host.beforeQuit)
	mygo.App.OnQuitCanceled(func() { host.quitting.Store(false) })

	mygo.App.OnLocaleChanged(func(string) { setMenu(host) })
	mygo.Theme.SetSource(host.GetSettings().source())
	return host
}

func setMenu(host *Host) {
	emit := func(action string) func(*mygo.MenuItem, *mygo.Window) {
		return func(_ *mygo.MenuItem, win *mygo.Window) {
			if win != nil {
				Menu.Emit(win, action)
			}
		}
	}
	// With no window left, a new tab or an open file needs one first.
	inWindow := func(action string) func(*mygo.MenuItem, *mygo.Window) {
		return func(_ *mygo.MenuItem, win *mygo.Window) {
			if win != nil {
				Menu.Emit(win, action)
			} else if action == "open" {
				go host.openDialog(host.target())
			} else {
				go host.target()
			}
		}
	}
	item := func(label, accelerator, action string) *mygo.MenuItem {
		return &mygo.MenuItem{Label: label, Accelerator: accelerator, Click: emit(action)}
	}
	headings := []*mygo.MenuItem{}
	for level := 1; level <= 6; level++ {
		headings = append(headings, item(locales.HeadingLevel(level), fmt.Sprintf("CmdOrCtrl+%d", level), fmt.Sprintf("h%d", level)))
	}
	mygo.App.SetMenu(mygo.NewMenu([]*mygo.MenuItem{
		{Label: mygo.App.Name(), Submenu: []*mygo.MenuItem{
			{Role: mygo.RoleAbout},
			{Label: locales.CheckUpdates(), Click: func(*mygo.MenuItem, *mygo.Window) { updater.CheckForUpdates() }},
			mygo.Separator(),
			item(locales.SettingsMenu(), "CmdOrCtrl+,", "settings"),
			mygo.Separator(),
			{Role: mygo.RoleServices},
			mygo.Separator(),
			{Role: mygo.RoleHide}, {Role: mygo.RoleHideOthers}, {Role: mygo.RoleUnhide},
			mygo.Separator(),
			{Role: mygo.RoleQuit},
		}},
		{Label: locales.Files(), Submenu: []*mygo.MenuItem{
			{Label: locales.NewTab(), Accelerator: "CmdOrCtrl+T", Click: inWindow("new-tab")},
			{Label: locales.NewWindow(), Accelerator: "CmdOrCtrl+N", Click: func(*mygo.MenuItem, *mygo.Window) { go host.another() }},
			{Label: locales.OpenFile(), Accelerator: "CmdOrCtrl+O", Click: inWindow("open")},
			item(locales.QuickOpen(), "CmdOrCtrl+Shift+O", "quick-open"),
			{Role: mygo.RoleOpenRecent},
			mygo.Separator(),
			item(locales.Save(), "CmdOrCtrl+S", "save"),
			item(locales.SaveAs(), "CmdOrCtrl+Shift+S", "save-as"),
			mygo.Separator(),
			item(locales.ExportPdf(), "CmdOrCtrl+Shift+E", "export-pdf"),
			item(locales.ExportHtml(), "", "export-html"),
			item(locales.Print(), "CmdOrCtrl+P", "print"),
			mygo.Separator(),
			item(locales.CleanImages(), "", "clean-images"),
			mygo.Separator(),
			item(locales.CloseTab(), "CmdOrCtrl+W", "close-tab"),
			item(locales.CloseWindow(), "CmdOrCtrl+Shift+W", "close-window"),
		}},
		{Role: mygo.RoleEditMenu},
		{Label: locales.Find(), Submenu: []*mygo.MenuItem{
			item(locales.FindMenu(), "CmdOrCtrl+F", "find"),
			item(locales.FindReplace(), "CmdOrCtrl+Alt+F", "find"),
			item(locales.FindFolder(), "CmdOrCtrl+Shift+F", "search"),
		}},
		{Label: locales.Paragraph(), Submenu: append(headings,
			item(locales.BodyText(), "CmdOrCtrl+0", "paragraph"),
			mygo.Separator(),
			item(locales.Table(), "CmdOrCtrl+Alt+T", "table"),
			item(locales.CodeBlock(), "CmdOrCtrl+Alt+C", "codeblock"),
			item(locales.MathBlock(), "CmdOrCtrl+Alt+B", "mathblock"),
			item(locales.Quote(), "CmdOrCtrl+Alt+Q", "quote"),
			mygo.Separator(),
			item(locales.OrderedList(), "CmdOrCtrl+Alt+O", "ol"),
			item(locales.UnorderedList(), "CmdOrCtrl+Alt+U", "ul"),
			item(locales.TaskList(), "CmdOrCtrl+Alt+X", "task"),
			mygo.Separator(),
			item(locales.Divider(), "CmdOrCtrl+Alt+-", "hr"),
			item(locales.Toc(), "", "toc"),
		)},
		{Label: locales.Format(), Submenu: []*mygo.MenuItem{
			item(locales.Bold(), "CmdOrCtrl+B", "bold"),
			item(locales.Italic(), "CmdOrCtrl+I", "italic"),
			item(locales.Strike(), "CmdOrCtrl+Shift+X", "strike"),
			item(locales.InlineCode(), "CmdOrCtrl+E", "code"),
			mygo.Separator(),
			item(locales.Link(), "CmdOrCtrl+K", "link"),
			item(locales.InsertImage(), "CmdOrCtrl+Ctrl+I", "image"),
		}},
		{Label: locales.View(), Submenu: []*mygo.MenuItem{
			item(locales.SourceMode(), "CmdOrCtrl+/", "source"),
			item(locales.FocusMode(), "F8", "focus-mode"),
			item(locales.Typewriter(), "F9", "typewriter"),
			mygo.Separator(),
			item(locales.Sidebar(), "CmdOrCtrl+Shift+L", "sidebar"),
			item(locales.FileTree(), "CmdOrCtrl+Shift+1", "files"),
			item(locales.Outline(), "CmdOrCtrl+Shift+2", "outline"),
			mygo.Separator(),
			item(locales.NextTab(), "Ctrl+Tab", "next-tab"),
			item(locales.PreviousTab(), "Ctrl+Shift+Tab", "prev-tab"),
			mygo.Separator(),
			// Cmd+0 is the paragraph command's, as in Typora.
			{Role: mygo.RoleResetZoom, Accelerator: "CmdOrCtrl+Shift+0"}, {Role: mygo.RoleZoomIn}, {Role: mygo.RoleZoomOut},
			mygo.Separator(),
			{Role: mygo.RoleToggleFullScreen}, {Role: mygo.RoleToggleDevTools},
		}},
		{Role: mygo.RoleWindowMenu},
	}))
}

func main() {
	mygo.Use(updater.New(updater.Options{Icon: updateIcon}))
	configure()
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
