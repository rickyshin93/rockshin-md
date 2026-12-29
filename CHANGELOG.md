# Changelog

## 0.0.9

- Rockshin MD has a new black and blue app icon.
- Update prompts now use native dialogs. When an update is installed, you can choose when to restart. If a document is still saving, the app waits for the save to finish before restarting.

## 0.0.8

- Right-click the document to apply formatting, insert Markdown examples, edit links, or open the document source. Right-click an image, table, or diagram to edit its source in place.
- Preserve mixed line endings through editing, undo, replacement, saving, and external reloads.
- Protect drafts and named files more reliably during automatic saving, rename, external modification, image import, closing, and application exit.
- Export PDF and HTML with the correct document images. HTML math now includes the styles and fonts needed offline.

## 0.0.6

- Load the active document first when restoring a session, and read background tabs when they are opened.
- Speed up directory searches, Quick Open, and file tree loading in large folders.
- Reduce work during typing, selection, and live preview in large documents.
- Load rendering and export features on demand and reduce the size of the Apple Silicon installer.

## 0.0.5

- macOS builds use a dedicated Rockshin MD release signing certificate. The installer and in-app update contain the same signed app.
- Existing installations can update from the Rockshin MD menu.

## 0.0.4

- Refined the tab bar with subtle separators, distinct icons for files and drafts, and a clearer active tab.
- Long titles fade only when clipped. Close controls appear on the active or hovered tab, and unsaved changes still show a dot.

## 0.0.3

- Tabs shrink as the window fills. Once they reach their minimum width, scroll horizontally with a trackpad or roll the mouse wheel over the tab bar.
- Opening or switching tabs and resizing the window bring the active tab into view. Editing preserves the tab bar's scroll position.

## 0.0.2

- Added English and Simplified Chinese. The interface follows the system language by default, and Settings → Language changes it across open windows.
- Fixed bold text that could look identical to the surrounding heading. Preview, source highlighting, PDF and HTML use distinct weights.
- Updated the English website with a screenshot of the English interface.

## 0.0.1

- First public release of Rockshin MD for Apple Silicon Macs and Windows x64.
- Edit plain Markdown with inline preview, tabs, a file tree, document outline, and local images.
- Preview Mermaid diagrams, math, tables, and footnotes. Export PDF or a standalone HTML file.
- Keep untitled drafts between sessions and protect named files against detected external edit conflicts.
- Check GitHub Releases for signed updates using the built-in MyGo updater.
