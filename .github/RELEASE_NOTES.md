This release introduces a dedicated Rockshin MD code signing certificate for macOS.

- The macOS installer and in-app update contain the same signed app.
- Existing installations can update from **Rockshin MD → Check for Updates…**.

### 中文

- macOS 版改用 Rockshin MD 专用发行证书签名，安装包与应用内更新包含同一份已签名的 App。
- 已安装的版本可通过「Rockshin MD → 检查更新…」升级。

### Downloads

- **Apple Silicon Mac, macOS 13+** `rockshin-md-0.0.5-arm64.dmg`
- **Windows x64 with WebView2** `rockshin-md-setup-0.0.5-amd64.exe`
- Verify downloads with `SHA256SUMS.txt`. The Mac app is self-signed with the project's release certificate and has no Apple notarization. For help opening it, see [Apple Support](https://support.apple.com/en-us/102445). The Windows installer has no Authenticode signature.
