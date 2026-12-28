# Rockshin MD

类 Typora 的所见即所得 Markdown 编辑器，macOS 优先。**性能是第一指标**，其次是简洁。

界面入口、实现位置和验证命令见 [FEATURE_MAP.md](FEATURE_MAP.md)。

## 技术栈

- 桌面壳：MyGo 0.10.0（Go + 系统 WKWebView），Go 1.27.4 装在 `.tools/go`，不动系统配置。
- 前端：原生 TypeScript + Vite，无 UI 框架。编辑器是 CodeMirror 6（视口虚拟化，大文档不卡）。
- 渲染：编辑区用 Lezer 语法树做 live preview 装饰；表格 / HTML 块 / PDF 导出走 markdown-it + DOMPurify；Mermaid 懒加载。

## 结构

- `main.go`：应用装配——菜单、文件关联（`OnOpenFile`）、启动恢复会话、退出。
- `store.go`：文稿存取层，不依赖 MyGo，可单测——打开/保存（临时文件 + rename 原子写）、外部修改与冲突检测、未命名文稿的草稿、会话文件。
- `tabs.go`：`Host`，页面调用的入口——每个窗口的标签页、自动保存（停手 2 秒 / 失焦 / 关闭）、关标签与关窗口时的询问。
- `host.go`：图片（落盘、`img://` 协议、复制、清理未引用）、PDF 导出、打开链接。
- `files.go`：文件树操作（新建/重命名/废纸篓）、文件夹内搜索与文件列表、页面要的右键菜单（`Popup`）、导出 HTML 落盘。
- `internal/windowchrome`：macOS 上让窗口缩放动画逐帧推进（cgo + Objective-C，移植自 RockshinOps），否则双击标题栏放大时页面先被拉伸再跳变。所以 macOS 构建是 `CGO_ENABLED=1`（`scripts/go.ts`），需要 Xcode 命令行工具。
- `settings.go`：偏好设置（`settings.json`，所有窗口共享，改了广播）与自定义 CSS。
- `src/editor.ts`：CodeMirror 装配与编辑命令；`src/preview.ts`：行内装饰（只算视口）；`src/blocks.ts`：块级挂件（mermaid / 表格 / HTML）。
- `src/syntax.ts`：GFM 之外的语法（公式、脚注），编辑器（Lezer）与导出（markdown-it）各一份规则，判定必须一致；`src/table.ts`：表格解析/回写。
- `src/main.ts`：标签栏与文稿切换——一个窗口只有一个编辑器，每个标签页保留自己的 `EditorState`（文本、撤销历史、选区）和滚动位置。
- `src/settings.ts`：页面侧的设置对象，编辑器插件运行时直接读它（专注 / 打字机 / 拼写检查），所以切标签不用逐个状态重配；`src/prefs.ts` 设置面板，`src/palette.ts` 快速打开。
- `src/prose.css`：渲染后 Markdown 与代码配色的样式，应用、打印、导出 HTML 共用一份。
- `src/render.ts`：按需加载 Markdown 渲染器、Mermaid 缓存、KaTeX；`src/markdown.ts`：markdown-it 与 HTML 消毒；`src/export.ts`：打印 DOM、代码高亮和单文件 HTML；`src/sidebar.ts`：侧边栏（文件树 + 大纲 + 搜索）。
- 界面文案统一放在 `locales/en.json` 和 `locales/zh-Hans.json`。`src/mygo.ts`、`src/locales.ts` 和 `locales/catalog_gen.go` 由 `mygo generate` 生成，不手改。

## 约定

- 一个窗口多个标签页（Chrome 式），没有用 MyGo 的文稿框架（它是一窗一文稿）。文稿的真相在 Go 的 `Store`，页面只是把编辑器文本推过去；推送串行（`push`），保证旧文本不会晚于新文本到达。
- 不丢字是硬约束：已命名文稿自动保存且不覆盖外部修改（冲突交给用户选）；未命名文稿写草稿，退出不询问，下次启动连同标签页一起恢复。动 `store.go` 先改 `store_test.go`。

- Markdown 源文本是唯一真相，编辑器不做 AST 往返序列化，打开再保存不改动用户没碰过的字节（保留 CRLF）。
- 行内装饰只遍历 `view.visibleRanges`；块级挂件只看顶层节点，且按事务增量更新（`blocks.ts` 的 `update`），`blocks.test.ts` 用随机编辑保证增量结果等于全量重建。新增块类型时守住这两条，别做全文扫描。
- 所有进 `innerHTML` 的 Markdown 产物必须过 `markdown.ts` 的 `toFragment`（DOMPurify）。页面是受信任页面，能调 Go。
- 重依赖（mermaid、KaTeX、语言包）一律动态 `import()`，不进首屏包。
- 图片：粘贴/拖入存到文稿同级的图片文件夹（设置项，默认 `assets/`），文中写相对路径；缩放过的图片写成 `<img width>`；本地图片经 `img://localhost/<绝对路径>` 加载，Go 侧只放行图片扩展名。
- 标题栏一行：红绿灯（Go 里 `TrafficLightPosition`）、侧栏按钮、标签、新建按钮都在 40 px 的中线上；右侧始终留至少 96 px 空白用来拖动和双击缩放，别再往这一行塞东西。
- WebKit 专属问题先查 `~/.claude/learnings/webkit.md`；布局以原生窗口为准，不信 Chrome。

## 命令

```sh
bun install && bun run setup   # 首次：依赖 + 项目内 Go 工具链
bun run dev                    # 开发（Vite :5193 + 原生窗口）
bun run check                  # 生成绑定 + tsc + go vet
bun run test                   # bun test + go test
bun run build                  # 打包到 build/darwin-arm64/
bun run smoke                  # 真实 WKWebView 冒烟：打开复杂文档、mermaid、图片、导出 PDF、性能（需先 build）
```

踩过的坑见 `.claude/learnings.md`。改完跑 `check`、`test`；动了渲染/导出再跑 `build` + `smoke`。产物与日志放 `.artifacts/`。

## Git 推送

默认从 GitHub 拉取。每次推送分支或标签都必须同时更新 GitHub 和 Gitea，确保同名引用的哈希一致。默认使用 `origin`，显式指定 `rihua` 也要双推。

- GitHub：`git@github.com:rickyshin93/rockshin-md.git`
- Gitea（`rihua`）：`ssh://git@git.rihua.online:8443/rickyshin/rockshin-md.git`

推送前用 `git remote get-url --push --all origin` 核对两个地址，用相同参数加 `--dry-run` 预演。任一端领先时先整合，禁止强推覆盖历史。
推送后分别用 `git ls-remote --refs --heads --tags origin` 和 `git ls-remote --refs --heads --tags rihua` 核对本次引用与本地哈希。单端失败或哈希不一致时先处理再复核，未对齐不能报告完成。
