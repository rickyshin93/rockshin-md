This patch improves performance when reopening sessions, navigating large folders, and editing large Markdown documents.

- Restore the active document first and load other tabs when you open them.
- Search large folders faster and spend less time updating live preview during edits and selection.
- The Apple Silicon installer is smaller. The macOS installer and in-app update contain the same signed app.
- Existing installations can update from **Rockshin MD → Check for Updates…**.

### 中文

- 恢复会话时优先载入当前文稿，切到其他标签时再读取正文。
- 加快大型文件夹搜索，减少长文档输入、选区变化和实时预览的开销。
- Apple 芯片版安装包更小，安装包与应用内更新包含同一份已签名的 App。
- 已安装的版本可通过「Rockshin MD → 检查更新…」升级。

### Downloads

- **Apple Silicon Mac, macOS 13+** `rockshin-md-0.0.6-arm64.dmg`
- **Windows x64 with WebView2** `rockshin-md-setup-0.0.6-amd64.exe`
- Verify downloads with `SHA256SUMS.txt`. The Mac app is self-signed with the project's release certificate and has no Apple notarization. For help opening it, see [Apple Support](https://support.apple.com/en-us/102445). The Windows installer has no Authenticode signature.
