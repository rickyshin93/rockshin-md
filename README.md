# Rockshin MD

A free, open-source desktop Markdown editor for writing with live formatting. Your notes stay in plain `.md` files alongside their images. Rockshin MD runs on Apple Silicon Macs and Windows x64 and ships under the MIT license.

[Website](https://rickyshin93.github.io/rockshin-md/) · [Download](https://github.com/rickyshin93/rockshin-md/releases/latest) · [简体中文](README.zh-CN.md) · [Report an issue](https://github.com/rickyshin93/rockshin-md/issues/new)

## What it does

- Format Markdown as you type, or switch to source mode.
- Work with multiple documents using tabs, a folder tree, an outline, and find and replace.
- Preview Mermaid diagrams, tables, math, footnotes, and local images. Embed a table of contents with `[toc]`.
- Export PDF or a single HTML file. HTML with math references the KaTeX stylesheet online.
- Restore untitled drafts after closing the app. Automatic saving is enabled by default for named files.

The interface follows the system language by default. In **Settings → Language**, you can choose English or Simplified Chinese. The app does not require an account or upload documents. Update checks connect to GitHub, and remote images and links use their own destinations.

## Install

| Platform | Installer |
| --- | --- |
| Apple Silicon Mac, macOS 13+ | `rockshin-md-<version>-arm64.dmg`. Open it and drag Rockshin MD into Applications. |
| Windows x64 with WebView2 | `rockshin-md-setup-<version>-amd64.exe`. Run the installer. |

Find both installers and `SHA256SUMS.txt` on the [latest release](https://github.com/rickyshin93/rockshin-md/releases/latest). The macOS app has no Apple notarization and may require approval in Privacy & Security the first time you open it. The Windows installer has no Authenticode signature, so Windows may show a publisher warning.

The first public release has a new app identity. If you used a **New Markdown** development build, save any untitled drafts to Markdown files in that build, then open those files in Rockshin MD.

## Updates

Rockshin MD checks for updates after launch and daily while it runs. Choose **Rockshin MD → Check for Updates…** to check manually. MyGo verifies update archives with the app's embedded Ed25519 public key before installation. It prompts before installing by default. Keep a writable installation for in-app updates.

## Build from source

Use [Bun](https://bun.sh/) and Go 1.27.3 or later. macOS builds require Xcode Command Line Tools for the native window integration. Apple Silicon users can run `bun run setup` to install the project's Go toolchain locally.

```sh
bun install --frozen-lockfile
bun run dev
bun run check
bun run test
bun run build
```

The build writes the app and installer under `build/`. On a Mac, `bun run smoke` exercises the built frontend in a real WKWebView.

## Release

Update `package.json`, add a matching version section to `CHANGELOG.md`, and run `bun scripts/build-website.ts` to refresh the download links. Commit the changes and push an annotated `v<version>` tag with the release notes. GitHub Actions builds both native installers and publishes them together with verified update assets and checksums. Tagged builds require the repository's `MYGO_UPDATER_PRIVATE_KEY` secret. Keep a secure backup of the original key outside Git so installed versions can continue to trust releases.

Tagged macOS builds also require `MACOS_RELEASE_P12` (the base64-encoded self-signed release identity) and `MACOS_RELEASE_P12_PASSWORD`. Keep the PKCS#12 backup and its password in secure storage. The macOS runner uses the [pinned certificate fingerprint](macos-release-fingerprint.txt) to sign the app and DMG, then checks that the DMG and update archive contain the same signed app.

The website is served from `website/` by GitHub Pages. See the [MIT license](LICENSE).
