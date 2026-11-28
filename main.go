package main

import (
	"fmt"
	"log"

	"github.com/egoist/mygo"
	_ "github.com/egoist/mygo/locales/zh-Hans"
	"github.com/egoist/mygo/plugins/updater"
)

func configure() *Host {
	mygo.App.SetLanguages("zh-Hans")
	dataDir, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		log.Fatal(err)
	}
	host := newHost(dataDir)
	mygo.Bind(host)
	mygo.Protocol.HandleFunc("img", serveImage)

	// Files opened from Finder, the Dock or the recent menu, also the ones the app starts with.
	var pending []string
	mygo.App.OnOpenFile(func(path string) {
		if !mygo.App.IsReady() {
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
		host.reopen()
		for _, path := range pending {
			host.open(host.target(), path)
		}
	})
	mygo.App.OnWindowAllClosed(host.keepRunning)
	mygo.App.OnActivate(func(hasVisibleWindows bool) {
		if !hasVisibleWindows {
			go host.target()
		}
	})
	mygo.App.OnBeforeQuit(host.beforeQuit)
	mygo.App.OnQuitCanceled(func() { host.quitting.Store(false) })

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
	for i, name := range []string{"一级标题", "二级标题", "三级标题", "四级标题", "五级标题", "六级标题"} {
		headings = append(headings, item(name, fmt.Sprintf("CmdOrCtrl+%d", i+1), fmt.Sprintf("h%d", i+1)))
	}
	mygo.App.SetMenu(mygo.NewMenu([]*mygo.MenuItem{
		{Label: mygo.App.Name(), Submenu: []*mygo.MenuItem{
			{Role: mygo.RoleAbout},
			{Label: "检查更新…", Click: func(*mygo.MenuItem, *mygo.Window) { updater.CheckForUpdates() }},
			mygo.Separator(),
			item("设置…", "CmdOrCtrl+,", "settings"),
			mygo.Separator(),
			{Role: mygo.RoleServices},
			mygo.Separator(),
			{Role: mygo.RoleHide}, {Role: mygo.RoleHideOthers}, {Role: mygo.RoleUnhide},
			mygo.Separator(),
			{Role: mygo.RoleQuit},
		}},
		{Label: "文件", Submenu: []*mygo.MenuItem{
			{Label: "新建标签页", Accelerator: "CmdOrCtrl+T", Click: inWindow("new-tab")},
			{Label: "新建窗口", Accelerator: "CmdOrCtrl+N", Click: func(*mygo.MenuItem, *mygo.Window) { go host.another() }},
			{Label: "打开…", Accelerator: "CmdOrCtrl+O", Click: inWindow("open")},
			item("快速打开…", "CmdOrCtrl+Shift+O", "quick-open"),
			{Role: mygo.RoleOpenRecent},
			mygo.Separator(),
			item("保存", "CmdOrCtrl+S", "save"),
			item("另存为…", "CmdOrCtrl+Shift+S", "save-as"),
			mygo.Separator(),
			item("导出 PDF…", "CmdOrCtrl+Shift+E", "export-pdf"),
			item("导出 HTML…", "", "export-html"),
			item("打印…", "CmdOrCtrl+P", "print"),
			mygo.Separator(),
			item("清理未引用的图片…", "", "clean-images"),
			mygo.Separator(),
			item("关闭标签页", "CmdOrCtrl+W", "close-tab"),
			item("关闭窗口", "CmdOrCtrl+Shift+W", "close-window"),
		}},
		{Role: mygo.RoleEditMenu},
		{Label: "查找", Submenu: []*mygo.MenuItem{
			item("查找…", "CmdOrCtrl+F", "find"),
			item("查找和替换…", "CmdOrCtrl+Alt+F", "find"),
			item("在文件夹中查找…", "CmdOrCtrl+Shift+F", "search"),
		}},
		{Label: "段落", Submenu: append(headings,
			item("正文", "CmdOrCtrl+0", "paragraph"),
			mygo.Separator(),
			item("表格", "CmdOrCtrl+Alt+T", "table"),
			item("代码块", "CmdOrCtrl+Alt+C", "codeblock"),
			item("公式块", "CmdOrCtrl+Alt+B", "mathblock"),
			item("引用", "CmdOrCtrl+Alt+Q", "quote"),
			mygo.Separator(),
			item("有序列表", "CmdOrCtrl+Alt+O", "ol"),
			item("无序列表", "CmdOrCtrl+Alt+U", "ul"),
			item("任务列表", "CmdOrCtrl+Alt+X", "task"),
			mygo.Separator(),
			item("分隔线", "CmdOrCtrl+Alt+-", "hr"),
			item("目录", "", "toc"),
		)},
		{Label: "格式", Submenu: []*mygo.MenuItem{
			item("加粗", "CmdOrCtrl+B", "bold"),
			item("斜体", "CmdOrCtrl+I", "italic"),
			item("删除线", "CmdOrCtrl+Shift+X", "strike"),
			item("行内代码", "CmdOrCtrl+E", "code"),
			mygo.Separator(),
			item("链接", "CmdOrCtrl+K", "link"),
			item("图片…", "CmdOrCtrl+Ctrl+I", "image"),
		}},
		{Label: "视图", Submenu: []*mygo.MenuItem{
			item("源码模式", "CmdOrCtrl+/", "source"),
			item("专注模式", "F8", "focus-mode"),
			item("打字机模式", "F9", "typewriter"),
			mygo.Separator(),
			item("侧边栏", "CmdOrCtrl+Shift+L", "sidebar"),
			item("文件树", "CmdOrCtrl+Shift+1", "files"),
			item("大纲", "CmdOrCtrl+Shift+2", "outline"),
			mygo.Separator(),
			item("下一个标签页", "Ctrl+Tab", "next-tab"),
			item("上一个标签页", "Ctrl+Shift+Tab", "prev-tab"),
			mygo.Separator(),
			// Cmd+0 is the paragraph command's, as in Typora.
			{Role: mygo.RoleResetZoom, Accelerator: "CmdOrCtrl+Shift+0"}, {Role: mygo.RoleZoomIn}, {Role: mygo.RoleZoomOut},
			mygo.Separator(),
			{Role: mygo.RoleToggleFullScreen}, {Role: mygo.RoleToggleDevTools},
		}},
		{Role: mygo.RoleWindowMenu},
	}))
	mygo.Theme.SetSource(host.GetSettings().source())
	return host
}

func main() {
	mygo.Use(updater.Plugin)
	configure()
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
