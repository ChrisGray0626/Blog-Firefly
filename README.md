# Blog-Firefly

基于 [CuteLeaf/Firefly](https://github.com/CuteLeaf/Firefly) 二次开发的个人博客。

## 新增功能

- **Obsidian 文章同步**：将标记为博客内容的笔记写入站点文章目录。已有文章按 slug 原地更新，修改标题或分类也沿用原文件。
- **稳定的文章链接**：自动为文章生成独立 slug，支持随机或拼音形式；文章重命名或移动后，已有链接保持不变。
- **Footer 页面置底**：内容较少时，Footer 仍保持在页面底部。
- **圆形动态头像**：侧边栏头像采用响应式圆形裁切，并在鼠标悬停时旋转。

上游 Firefly 仍在持续更新；完整的主题功能、安装方法和配置说明请查阅[上游 README](https://github.com/CuteLeaf/Firefly#readme)与[上游官方文档](https://docs-firefly.cuteleaf.cn/)。

## 本地同步文章

- `pnpm sync-post` 或 `pnpm sync-post --vault` 扫描 `OBSIDIAN_VAULT_ROOT` 指定的默认仓库，该变量可在项目根目录的 `.env` 中配置。
- `pnpm sync-post --vault ""` 也使用默认仓库。
- `pnpm sync-post --vault "/path/to/vault"` 扫描指定的 Obsidian 仓库。
- `pnpm sync-post --file "/path/to/note.md"` 只同步一篇标记了 `blog: true` 的笔记。

`--vault` 和 `--file` 每次只能选一个。

## 通过 Worker 发布文章

在 Obsidian 的 QuickAdd 中，为 `Publish blog notes` 和 `Publish current note` 配置 Worker 的 `/publish` 地址和发布密钥。前者发布所有标记为 `blog: true` 的笔记，后者只发布当前打开且标记为 `blog: true` 的笔记。Worker 按 slug 匹配已有文章，每批有变化的稿件合并为一个提交，再更新 `main`。
