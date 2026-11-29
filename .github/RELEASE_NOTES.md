This patch refines the tab bar so open files and drafts are easier to scan.

- Inactive tabs have subtle separators. Files and drafts have distinct icons, and the active tab is easier to spot.
- Long titles fade only when clipped. Close controls appear on the active or hovered tab, and unsaved changes still show a dot.
- Existing installations can update from **Rockshin MD → Check for Updates…**.

### 中文

- 非活动标签之间加了细分隔线。文件和草稿使用不同图标，当前标签更容易辨认。
- 标题只在放不下时渐隐。选中或悬停时显示关闭按钮，未保存的标签保留圆点提示。
- 已安装的版本可通过「Rockshin MD → 检查更新」升级。

### Downloads

- **Apple Silicon Mac, macOS 13+** `rockshin-md-0.0.4-arm64.dmg`
- **Windows x64 with WebView2** `rockshin-md-setup-0.0.4-amd64.exe`
- Verify downloads with `SHA256SUMS.txt`. The macOS app is ad-hoc signed and has no Apple notarization. The Windows installer has no Authenticode signature. MyGo verifies the update archives with the app's Ed25519 public key.
