This patch adds English and Simplified Chinese, improves bold text in headings, and updates the English website screenshot.

- Rockshin MD follows the system language by default. Choose English or Simplified Chinese in **Settings → Language** to switch all open windows.
- Bold Markdown now has a distinct weight in headings, with corresponding styles in source mode and PDF/HTML output.
- Existing installations can update from **Rockshin MD → Check for Updates…**.

### 中文

- 新增简体中文与英文界面。默认跟随系统，也可以在「设置 → 语言」切换，已打开的窗口会同步更新。
- 修复标题里的粗体与普通标题文字看起来相同的问题，并统一源码模式和 PDF／HTML 导出的字重。
- 英文官网换成原生英文界面截图。

### Downloads

- **Apple Silicon Mac, macOS 13+:** `rockshin-md-0.0.2-arm64.dmg`
- **Windows x64 with WebView2:** `rockshin-md-setup-0.0.2-amd64.exe`
- Verify downloads with `SHA256SUMS.txt`. The macOS app is ad-hoc signed and has no Apple notarization. The Windows installer has no Authenticode signature. MyGo verifies the update archives with the app's Ed25519 public key.
