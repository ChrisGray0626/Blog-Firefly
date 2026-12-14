---
title: Firefly Obsidian 文章发布功能开发
published: '2026-12-14'
description: 博客文章在 Obsidian 中撰写和维护。发布时，希望直接在 Obsidian 中完成操作，省去打开博客工程、运行同步脚本和手动提交的步骤。
category: 开发
series: Firefly 改造计划
slug: f487d77b212b81ae
image: ''
tags:
  - 开发
  - Firefly
  - Obsidian
  - Cloudflare-Workers
updated: '2026-12-14'
---

# 需求描述

博客文章在 Obsidian 中撰写和维护。发布时，希望直接在 Obsidian 中完成操作，省去打开博客工程、运行同步脚本和手动提交的步骤。

# 解决方案

```text
Obsidian 笔记 → QuickAdd → Cloudflare Worker → GitHub
```

Obsidian 保存原稿。QuickAdd 把选中的 Markdown 发给 Cloudflare Worker，由 Worker 转换文章属性、生成发布副本并提交到博客仓库。站点托管服务从仓库取到新提交后构建网站。以后需要修改文章，回到 Obsidian 编辑原稿，再执行一次发布命令。

# 功能设计

## 标记要发布的笔记

QuickAdd 的 `Mark as blog` 命令用 Obsidian 的 `processFrontMatter()` 更新当前笔记的 YAML 属性。脚本将 `blog` 设为 `true`，并用 `Object.hasOwn()` 判断哪些属性还未设置。发布日期和 slug 只在对应属性缺失时生成，所以重复标记也会保留已有的 slug。

```js
await app.fileManager.processFrontMatter(file, (frontmatter) => {
	frontmatter.blog = true;

	const defaults = {
		blog_title: "",
		blog_description: "",
		blog_category: "",
		blog_series: "",
		blog_published: createBlogPublished,
		blog_slug: createBlogSlug,
		blog_image: "",
	};

	for (const [key, value] of Object.entries(defaults)) {
		if (!Object.hasOwn(frontmatter, key)) {
		frontmatter[key] =
			typeof value === "function" ? value() : value;
		}
	}
});
```

`createBlogPublished()` 取当前电脑的日期，`createBlogSlug()` 生成 16 位十六进制字符串。补上标题和分类后，笔记的发布属性如下。

```yaml
---
blog: true
blog_title: 一篇示例文章
blog_category: 开发
blog_published: 2026-01-01
blog_slug: "0123456789abcdef"
---
```

| Obsidian 属性 | Firefly 属性 | 规则 |
| --- | --- | --- |
| `blog` | — | 必须是布尔值 `true`。QuickAdd 按此字段选稿，Worker 会再次校验。 |
| `blog_title` | `title` | 必填，首次发布时用于生成文件名。 |
| `blog_category` | `category` | 必填，首次发布时用于确定文章分类目录。 |
| `blog_published` | `published` | 必填，格式为 `YYYY-MM-DD`。 |
| `blog_slug` | `slug` | 必填且唯一，用于匹配已有文章及生成网址。 |
| `blog_description` | `description` | 可选，文章摘要。 |
| `blog_series` | `series` | 可选，文章所属系列。 |
| `blog_image` | `image` | 可选，填写站点构建时可读取的封面地址。 |
| `tags` | `tags` | 可选，使用字符串列表，默认空列表。 |

slug 是文章的固定标识，也会出现在网址中。改标题、换分类或移动笔记时，保留原来的 `blog_slug`，下次发布就能更新同一篇文章。

## Obsidian 端发送稿件

### 读取并筛选稿件

`Publish current note` 读取当前打开的笔记，`Publish blog notes` 遍历知识库中的 Markdown 笔记。两条命令共用 `readNoteForPublishing()`。如果正在读取的笔记在当前编辑器里打开，函数直接取编辑器文本。其余笔记通过 Obsidian 的 `vault.read()` 读取。只有 YAML 中的 `blog` 是布尔值 `true` 时，函数才返回完整原文。

```js
async function readNoteForPublishing({ app, obsidian }, file) {
	const active = app.workspace.activeEditor;
	const editor = active?.file?.path === file.path ? active.editor : undefined;
	const text = editor ? editor.getValue() : await app.vault.read(file);
	const info = obsidian.getFrontMatterInfo(text);
	if (!info.exists) return;

	try {
		if (obsidian.parseYaml(info.frontmatter)?.blog === true) return text;
	} catch (error) {
		throw new Error(`无法解析笔记属性（${file.path}）\n${error.message}`, {
			cause: error,
		});
	}
}
```

### 发送发布请求

单篇命令将一篇原稿放入数组，批量命令将筛选通过的稿件放入同一个数组。两条命令都通过 `publishNotes()` 把数组作为 `posts` 发送给 Worker。

```js
const response = await obsidian.requestUrl({
	url,
	method: "POST",
	headers: { Authorization: `Bearer ${token}` },
	contentType: "application/json",
	body: JSON.stringify({ posts: notes }),
	throw: false,
});
```

`url` 和 `token` 来自 QuickAdd 的设置。Worker 用请求头里的 Bearer 密钥校验发布权限。收到失败响应时，QuickAdd 会显示 HTTP 状态和接口返回的错误。批量命令会把选中的稿件放在同一个请求里。如果发稿请求过大，可以改用单篇发布。

请求只携带 Markdown 文本。正文引用的图片和附件需要使用网站可以访问的链接，Obsidian 的内部链接也需要在发稿前改成读者可以打开的链接。

## Worker 校验稿件并判断改动

### 校验发布请求

Worker 只接受 `POST /publish`。通过路由和请求方法检查后，先核对请求头中的发布密钥，再解析请求体。`readSubmissions()` 要求 `posts` 是非空的 Markdown 字符串数组。密钥错误返回 `401`，稿件校验失败返回 `400`。 [src/index.ts](https://github.com/ChrisGray0626/Blog-Firefly-Publisher/blob/main/src/index.ts#L50-L64)

```ts
if (
	request.headers.get("Authorization") !== `Bearer ${env.PUBLISH_TOKEN}`
) {
	return Response.json(
		{ error: "Invalid publication token." },
		{ status: 401 },
	);
}

let source: Map<string, SyncPost>;
try {
	source = readSubmissions(await request.json());
} catch (error) {
	return Response.json({ error: errorMessage(error) }, { status: 400 });
}
```

### 转换文章属性

`indexPostsBySlug()` 检查 YAML 中的 `blog: true`，用 Zod 校验必填字段和日期，再把 `blog_title`、`blog_category` 等字段转成 Firefly 的文章属性。它以 slug 为键记录每篇稿件。同一个请求出现重复 slug 时，整批在提交前停止。 [src/sync-post-content.ts](https://github.com/ChrisGray0626/Blog-Firefly-Publisher/blob/main/src/sync-post-content.ts#L30-L50)

```ts
const sourceFrontmatterSchema = z
	.object({
		blog_title: textSchema,
		blog_description: optionalTextSchema,
		blog_category: textSchema,
		blog_series: optionalTextSchema,
		blog_published: publishedSchema,
		blog_slug: textSchema,
		blog_image: optionalTextSchema,
		tags: tagsSchema.default([]),
	})
	.transform((data) => ({
		title: data.blog_title,
		published: data.blog_published,
		description: data.blog_description,
		category: data.blog_category,
		series: data.blog_series,
		slug: data.blog_slug,
		image: data.blog_image,
		tags: data.tags,
	}));
```

### 按 Slug 生成变更

Worker 从 `main` 的同一个提交读取已有文章，以这份内容作为对比基准。`planPostChanges()` 先按 slug 找旧稿，再比较正文和发布属性。已有文章沿用原文件路径，新文章按分类和标题生成路径。目标路径已被其他 slug 占用时，发布会报错。 [src/sync-post-content.ts](https://github.com/ChrisGray0626/Blog-Firefly-Publisher/blob/main/src/sync-post-content.ts#L149-L164)

```ts
const existingPost = targetPostsBySlug.get(slug);
if (existingPost && !hasPostChanged(post, existingPost)) {
	continue;
}

// 相同 slug 复用原路径，新文章才用分类和标题生成路径。
const filePath =
	existingPost?.filePath ?? buildPostFilePath(post, postsDirectory);
const occupyingSlug = slugsByPostPath.get(filePath);
if (occupyingSlug && occupyingSlug !== slug) {
	throw new Error(
		`Post path is already used by slug "${occupyingSlug}": ${filePath}`,
	);
}
// 把本次计划使用的路径也加入索引，以检查同批来稿之间的冲突。
slugsByPostPath.set(filePath, slug);
```

| 结果 | 处理方式 |
| --- | --- |
| 新增 | 仓库中找不到对应 slug，创建文章文件，更新日期取发布日期。 |
| 改动 | 找到同一 slug，且正文或发布属性有变化。沿用原文件路径，保留 Firefly 独有属性，并记录更新日期。 |
| 无变化 | 正文和发布属性一致，跳过写入。 |

## 将变更提交到 GitHub

### 创建提交

`commitGitHubPosts()` 将本次需要写入的文件合并为一个提交，通过 GitHub GraphQL 的 `createCommitOnBranch` 写入 `main`。`expectedHeadOid` 是 Worker 读取旧稿时的分支头。如果期间已有其他提交更新了分支，GitHub 会拒绝写入，Worker 返回 `409`。所有稿件都无变化时，函数会直接返回。 [src/github.ts](https://github.com/ChrisGray0626/Blog-Firefly-Publisher/blob/main/src/github.ts#L105-L116)

```ts
input: {
	branch: { repositoryNameWithOwner: repository, branchName: branch },
	// 用读取时的分支头作为提交前提，避免覆盖并发发布。
	expectedHeadOid,
	message: { headline: "feat(post): publish posts" },
	fileChanges: {
		additions: changes.map(({ filePath, content }) => ({
			path: filePath,
			contents: Buffer.from(content, "utf8").toString("base64"),
		})),
	},
},
```

### 返回发布结果

Worker 按来稿顺序返回结果。它通过 slug 从变更计划中找到每篇文章的状态，没有对应变更的稿件返回 `unchanged`。QuickAdd 据此显示新增、改动或无变化，有改动时还会显示 GitHub 提交链接。 [src/index.ts](https://github.com/ChrisGray0626/Blog-Firefly-Publisher/blob/main/src/index.ts#L109-L119)

```ts
const commitUrl = await commitGitHubPosts(repository, token, snapshot.headOid, changes);
const statusBySlug = new Map(changes.map(({ slug, kind }) => [slug, kind]));
return Array.from(source, ([slug, { frontmatter }]) => {
	const status = statusBySlug.get(slug);
	return {
		slug,
		title: frontmatter.title,
		status: status ?? "unchanged",
		commitUrl: status ? commitUrl : undefined,
	};
});
```

## 构建与上线

### 区分代码检查和站点构建

博客仓库的 GitHub Actions 用于检查代码。`paths-ignore` 会跳过只改动文章目录的推送。站点托管服务从 `main` 获取文章提交，再执行构建和部署。 [.github/workflows/build.yml](https://github.com/ChrisGray0626/Blog-Firefly/blob/main/.github/workflows/build.yml#L3-L9)

```yaml
on:
  push:
    branches: [ main ]
    paths-ignore:
      - 'src/content/posts/**'
  pull_request:
    branches: [ main ]
```

## 部署发布服务

### 配置部署参数

Publisher 仓库的 `Deploy Publisher` 工作流会在 `main` 收到推送后运行，也可以在 GitHub Actions 中手动运行。工作流先执行类型检查，再使用 Wrangler 部署 Cloudflare Worker。

在 Publisher 仓库的 Actions Secrets 中配置以下参数。

| 参数 | 用途 |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 账号 ID。 |
| `CLOUDFLARE_API_TOKEN` | 用于部署 Worker，需有编辑 Cloudflare Workers 的权限。 |
| `BLOG_FIREFLY_REPO_TOKEN` | 用于读写博客文章。令牌只授权博客仓库，权限为 `Contents: Read and write`。 |
| `PUBLISH_TOKEN` | 用于校验 QuickAdd 发布请求，与客户端填写的发布密钥一致。 |

### 将密钥传给 Worker

部署步骤把 Actions 的 `BLOG_FIREFLY_REPO_TOKEN` 映射为 Worker 使用的 `GITHUB_TOKEN`，并将它与 `PUBLISH_TOKEN` 写入临时密钥文件。Wrangler 使用这个文件部署 Worker。 [.github/workflows/deploy.yml](https://github.com/ChrisGray0626/Blog-Firefly-Publisher/blob/main/.github/workflows/deploy.yml#L49-L59)

```bash
node --input-type=module - "$secrets_file" <<'JS'
import { writeFileSync } from "node:fs";

const secrets = {
  GITHUB_TOKEN: process.env.BLOG_FIREFLY_REPO_TOKEN,
  PUBLISH_TOKEN: process.env.PUBLISH_TOKEN,
};
writeFileSync(process.argv[2], JSON.stringify(secrets));
JS

pnpm exec wrangler deploy --secrets-file "$secrets_file"
```
