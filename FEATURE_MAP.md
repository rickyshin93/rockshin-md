# Rockshin MD 功能入口

| 区域 | 入口 | 实现 |
| --- | --- | --- |
| 文稿与标签 | `#tabs`、`#new-tab` | `src/main.ts`、`tabs.go`、`store.go` |
| 正文与源码 | `#editor .cm-content`、菜单「视图 → 源码模式」 | `src/editor.ts`、`src/preview.ts`、`src/blocks.ts` |
| 正文右键 | `.cm-scroller`、`.cm-block`、`.cm-img` | `src/editor-menu.ts`、`src/main.ts`、`files.go` |
| 表格编辑 | `.cm-block-table`、`.cm-table-tools` | `src/blocks.ts`、`src/table.ts` |
| 文件、搜索与大纲 | `#side-toggle`、`#sidebar`、`#outline` | `src/sidebar.ts`、`src/sidebar-panel.ts`、`files.go` |
| 查找替换与快速打开 | `.cm-search`、`#palette` | `src/find.ts`、`src/palette.ts` |
| 偏好设置 | 应用菜单「设置」 | `src/prefs.ts`、`src/settings.ts`、`settings.go` |
| 打印与导出 | 菜单「文件」 | `src/export.ts`、`host.go`、`files.go` |
| 检查更新并重启 | 应用菜单「检查更新」 | `main.go`、`update_manager.go`、`update_text.go` |

日常后台验证用 `bun run check` 和 `bun run test`。发版前运行 `bun run build` 和 `bun run smoke`，后者会打开原生窗口。
