---
title: Firefly Obsidian 文章发布功能开发
published: 2026-12-14
updated: 2026-12-17
description: 博客文章在 Obsidian 中撰写和维护。发布时，希望直接在 Obsidian 中完成操作，省去打开博客工程、运行同步脚本和手动提交的步骤。
category: 开发
series: Firefly 改造计划
slug: f487d77b212b81ae
image: ""
tags:
  - 开发
  - Firefly
  - Obsidian
  - Cloudflare-Workers
---

# 需求描述

博客文章在 Obsidian 中撰写和维护。发布时，希望直接在 Obsidian 中完成操作，省去打开博客工程、运行同步脚本和手动提交的步骤。

# 解决方案

```text
Obsidian 笔记 → QuickAdd → Cloudflare Worker → GitHub
```

Obsidian 保存原稿。QuickAdd 将笔记属性转换成 Firefly 的文章属性，生成 Markdown 成稿和发布路径。Cloudflare Worker 从成稿读取 slug，按发布路径将成稿原样提交到博客仓库。站点托管服务从仓库取到新提交后构建网站。以后需要修改文章，回到 Obsidian 编辑原稿，再执行一次发布命令。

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

`createBlogPublished()` 取当前电脑的日期，`createBlogSlug()` 生成 16 位十六进制字符串。下面是一篇已填写标题和分类、并包含更新时间的笔记。

```yaml
---
blog: true
blog_title: 一篇示例文章
blog_category: 开发
blog_published: 2026-01-01
update_time: 2026-01-02 09:30:00
blog_slug: "0123456789abcdef"
---
```

| Obsidian 属性 | Firefly 属性 | 规则 |
| --- | --- | --- |
| `blog` | — | 必须是布尔值 `true`。QuickAdd 按此字段选稿。 |
| `blog_title` | `title` | 必填，用于生成文件名。 |
| `blog_category` | `category` | 必填，用于确定文章分类目录。 |
| `blog_published` | `published` | 必填，格式为 `YYYY-MM-DD`。 |
| `update_time` | `updated` | 可选，取笔记更新时间的日期。日期有效且晚于发布日期时写入。 |
| `blog_slug` | `slug` | 必填且唯一，用于匹配已有文章及生成网址。 |
| `blog_description` | `description` | 可选，文章摘要。 |
| `blog_series` | `series` | 可选，文章所属系列。 |
| `blog_image` | `image` | 可选，填写站点构建时可读取的封面地址。 |
| `tags` | `tags` | 可选，使用字符串列表，默认空列表。 |

slug 是文章的固定标识，也会出现在网址中。改标题、换分类或移动笔记时，保留原来的 `blog_slug`，下次发布就能更新同一篇文章。

## Obsidian 端生成并发送稿件

### 读取并筛选稿件

`Publish current note` 读取当前打开的笔记，`Publish blog notes` 遍历知识库中的 Markdown 笔记。两条命令共用 `readNoteForPublishing()`。如果正在读取的笔记在当前编辑器里打开，函数直接取编辑器文本。其余笔记通过 Obsidian 的 `vault.read()` 读取。QuickAdd 解析笔记的 YAML，只处理 `blog` 为布尔值 `true` 的笔记。

### 生成发布路径和成稿

QuickAdd 按上表将笔记属性转换为 Firefly 的文章属性，用 `stringifyYaml()` 生成新的 YAML，再拼接原正文。发布路径由分类和标题组成，格式为 `分类/标题.md`。例如分类为「开发」、标题为「一篇示例文章」时，QuickAdd 发送的 `path` 为 `开发/一篇示例文章.md`。这个路径相对于 Worker 配置的内容目录。

上例的更新时间晚于发布日期，成稿写入 `updated: 2026-01-02`。重复发布同一份笔记时，成稿中的更新日期仍取原笔记的 `update_time`。

```js
const updated = readUpdateDate(properties.update_time);
const frontmatter = obsidian.stringifyYaml({
	title,
	published,
	...(updated && updated > published ? { updated } : {}),
	description: properties.blog_description?.trim() ?? "",
	category,
	series: properties.blog_series?.trim() ?? "",
	slug,
	image: properties.blog_image?.trim() ?? "",
	tags: properties.tags ?? [],
});
return {
	path: `${category}/${title}.md`,
	content: `---\n${frontmatter.trimEnd()}\n---\n${text.slice(info.contentStart)}`,
	title,
};
```

### 发送发布请求

单篇命令发送一篇成稿，批量命令将筛选通过的成稿放进同一个请求。每篇稿件在 `posts` 中包含 `path` 和 `content`。标题留在 QuickAdd，用于显示发布结果。

```js
const response = await obsidian.requestUrl({
	url,
	method: "POST",
	headers: { Authorization: `Bearer ${token}` },
	contentType: "application/json",
	body: JSON.stringify({ posts: notes.map(({ path, content }) => ({ path, content })) }),
	throw: false,
});
```

`url` 和 `token` 来自 QuickAdd 的设置。Worker 用请求头里的 Bearer 密钥校验发布权限。收到失败响应时，QuickAdd 会显示 HTTP 状态和接口返回的错误。

正文引用的图片和附件需要使用网站可以访问的链接，Obsidian 的内部链接也需要在发稿前改成读者可以打开的链接。

## Worker 校验稿件并判断改动

### 校验发布请求

Worker 接受 `POST /publish`。通过路由和请求方法检查后，先核对发布密钥，再读取请求体。`readSubmissions()` 要求 `posts` 是非空数组，每项包含相对于内容目录的 Markdown 路径和完整成稿。每篇成稿的 YAML 必须包含非空字符串 `slug`。密钥错误返回 `401`，稿件校验失败或同批出现重复的 slug 或路径时返回 `400`。

```ts
let submissions: ReturnType<typeof readSubmissions>;
try {
	submissions = readSubmissions(await request.json(), directory);
} catch (error) {
	return Response.json({ error: errorMessage(error) }, { status: 400 });
}
```

### 按 Slug 生成变更

Worker 从目标分支的同一个提交读取已有文章，以这份内容作为对比基准。`planPostChanges()` 按 slug 识别稿件，并以本次请求里的路径为准。`content` 即写入仓库的完整 Markdown。新建或移动稿件时，如果目标路径已被占用，Worker 返回 `409`。

| 结果 | 处理方式 |
| --- | --- |
| 新增 | 新 slug 按本次提交的路径创建文件，返回 `created`。 |
| 改动 | 同一 slug 的路径或内容有变化，返回 `updated`。路径变化时写入新文件并删除原文件。 |
| 无变化 | 同一 slug 的路径和内容均相同，跳过写入，返回 `unchanged`。 |

## 将变更提交到 GitHub

### 创建提交

`commitGitHubPosts()` 使用 GitHub GraphQL 的 `createCommitOnBranch` 将整批变更提交到目标分支。移动文章时，新路径加入 `additions`，原路径加入 `deletions`，两者在同一个提交中生效。`expectedHeadOid` 是 Worker 读取旧稿时的分支头。如果期间已有其他提交更新了分支，GitHub 会拒绝写入，Worker 返回 `409`。所有稿件都无变化时，函数直接返回。

```ts
fileChanges: {
	additions: additions.map(({ path, content }) => ({
		path,
		contents: Buffer.from(content, "utf8").toString("base64"),
	})),
	deletions: deletions.map((path) => ({ path })),
},
```

### 返回发布结果

Worker 按来稿顺序返回每篇文章的 `slug`、`path` 和 `status`，其中 `path` 相对于内容目录。有改动的稿件共享同一个 `commitUrl`。QuickAdd 按结果顺序对应本地文章标题，显示新增、改动或无变化，有改动时还会显示 GitHub 提交链接。

```ts
return Response.json({
	posts: posts.map(({ path, ...post }) => ({
		...post,
		path: path.slice(directory.length + 1),
		commitUrl: post.status === "unchanged" ? undefined : commitUrl,
	})),
});
```

## Worker 部署

Publisher 仓库的 `Deploy Publisher` 工作流会在 `main` 收到推送后运行，也可以在 GitHub Actions 中手动运行。工作流先执行类型检查，再使用 Wrangler 部署 Cloudflare Worker。

### 配置参数

在 Publisher 仓库的 `wrangler.jsonc` 中配置发布目标。Firefly 的内容目录为 `src/content/posts`，所以路径 `开发/一篇示例文章.md` 对应博客仓库中的 `src/content/posts/开发/一篇示例文章.md`。

| 参数 | 用途 |
| --- | --- |
| `GITHUB_REPOSITORY` | 博客仓库。 |
| `GITHUB_BRANCH` | 目标分支，Firefly 使用 `main`。 |
| `CONTENT_DIRECTORY` | 博客仓库中的文章根目录。 |

在 Publisher 仓库的 Actions Secrets 中配置以下参数。

| 参数 | 用途 |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 账号 ID。 |
| `CLOUDFLARE_API_TOKEN` | 用于部署 Worker，需有编辑 Cloudflare Workers 的权限。 |
| `BLOG_FIREFLY_REPO_TOKEN` | 用于读写博客文章。令牌只授权博客仓库，权限为 `Contents: Read and write`。 |
| `PUBLISH_TOKEN` | 用于校验 QuickAdd 发布请求，与客户端填写的发布密钥一致。 |

### 将密钥传给 Worker

部署步骤把 Actions 的 `BLOG_FIREFLY_REPO_TOKEN` 映射为 Worker 使用的 `GITHUB_TOKEN`，并将它与 `PUBLISH_TOKEN` 写入临时密钥文件。Wrangler 使用这个文件部署 Worker。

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
