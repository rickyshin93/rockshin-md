This patch adds in-place editing from the editor context menu and fixes document loss and conflict cases found in final review.

- Right-click the document to apply formatting, insert Markdown examples, edit links, or open the document source. Right-click an image, table, or diagram to edit its source in place.
- Preserve mixed line endings through editing, undo, replacement, saving, and external reloads.
- Protect drafts and named files more reliably during automatic saving, rename, external modification, image import, closing, and application exit.
- Export PDF and HTML with the correct document images. HTML math now includes the styles and fonts needed offline.
- Existing installations can update from **Rockshin MD → Check for Updates…**.

- 正文右键可设置格式、插入 Markdown 示例、编辑链接或整篇源码；右键图片、表格或图表可就地编辑对应源码。
- 混合换行在编辑、撤销、替换、保存和外部重载后保持不变。
- 自动保存、重命名、外部修改、图片导入、关闭文稿和退出应用时的草稿与正式文件保护更可靠。
- PDF 和 HTML 导出使用正确文稿的图片；含公式的 HTML 内嵌样式和字体，离线也能显示。
- 已安装的版本可通过「Rockshin MD → 检查更新…」升级。

- **Apple Silicon Mac, macOS 13+** `rockshin-md-0.0.8-arm64.dmg`
- **Windows x64 with WebView2** `rockshin-md-setup-0.0.8-amd64.exe`
- Verify downloads with `SHA256SUMS.txt`. The Mac app is self-signed with the project's release certificate and has no Apple notarization. For help opening it, see [Apple Support](https://support.apple.com/en-us/102445). The Windows installer has no Authenticode signature.
