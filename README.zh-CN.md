# Rockshin MD

Rockshin MD 是一款开源、本地优先的桌面 Markdown 编辑器。边写边看排版，随时切到源码模式，文稿和图片仍保存在自己的文件夹。

[官网](https://rickyshin93.github.io/rockshin-md/zh/) · [下载安装包](https://github.com/rickyshin93/rockshin-md/releases/latest) · [English](README.md)

- 用标签页、文件树和大纲在多个文稿之间切换。
- 正文右键可查看 Markdown 写法、设置格式或编辑整篇源码。右键图片、表格或图表可就地编辑源码。按住 Shift 右键打开系统菜单。
- 即时预览 Mermaid、公式、表格、脚注和本地图片。
- 导出 PDF 或独立 HTML。含公式的 HTML 会内嵌公式样式和字体，离线也能显示。
- 默认自动保存已命名文稿，恢复未命名草稿时会重新打开对应标签页。

界面默认跟随系统语言，也可以在「设置 → 语言」选择简体中文或英文。

macOS 13 及以上的 Apple 芯片 Mac 使用 `.dmg`。装有 WebView2 的 Windows x64 使用 `-setup-…-amd64.exe`。macOS 版未经 Apple 公证，首次打开可能需要在「隐私与安全性」中点「仍要打开」。Windows 安装包没有 Authenticode 签名，系统可能提示未知发布者。

应用启动后会检查 GitHub Releases，运行期间每天再检查一次，也可以用 **Rockshin MD → 检查更新…** 手动检查。MyGo 在安装前验证更新归档的签名。

如果用过 New Markdown 开发版，请先在旧版把未命名草稿保存为 Markdown 文件，再用 Rockshin MD 打开。

构建与发布命令见 [English README](README.md)。代码遵循 [MIT 许可证](LICENSE)。
