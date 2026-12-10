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
- `pnpm sync-post --file "/path/to/article.md"` 读取一篇源稿。

`--vault` 和 `--file` 每次只能选一个。

## 通过 GitHub Actions 发布文章

`Publish Article` 工作流通过 `markdown` 接收一篇来稿，或通过 `articles` 接收由多篇 Markdown 组成的 JSON 数组字符串。每篇来稿包含 `blog: true`、文章属性和正文。`workflow_dispatch` 的全部输入合计上限为 65,535 个字符，超出时按文章边界拆批，等待上一批成功后再发送下一批。调用方使用仅授权此仓库、权限为 `Actions: write` 的令牌。

每批只检出一次 `main`、安装一次依赖。工作流通过 `pnpm sync-post --file <路径>` 逐篇导入，相同 slug 更新原文件，内容相同则跳过。每篇有变化的文章各产生一个 commit，整批成功后一起推送到 `main`。发布工作流不执行站点构建。批内任一来稿报错时，整批都不会推送，原因见运行记录。
