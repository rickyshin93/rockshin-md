This patch makes it easier to find and switch between tabs when many files are open.

- Tabs shrink to fit the window. When they reach their minimum width, swipe horizontally on a trackpad or use the mouse wheel over the tab bar.
- Opening or switching tabs and resizing the window bring the active tab into view. Editing preserves the tab bar's scroll position.
- Existing installations can update from **Rockshin MD → Check for Updates…**.

### 中文

- 标签随窗口宽度缩窄。放不下时，可以用触控板横滑，或将鼠标移到标签栏上滚动。
- 新建、切换标签或调整窗口宽度时会自动露出当前标签。编辑文档时保留标签栏的滚动位置。
- 已安装的版本可通过「Rockshin MD → 检查更新」升级。

### Downloads

- **Apple Silicon Mac, macOS 13+** `rockshin-md-0.0.3-arm64.dmg`
- **Windows x64 with WebView2** `rockshin-md-setup-0.0.3-amd64.exe`
- Verify downloads with `SHA256SUMS.txt`. The macOS app is ad-hoc signed and has no Apple notarization. The Windows installer has no Authenticode signature. MyGo verifies the update archives with the app's Ed25519 public key.
