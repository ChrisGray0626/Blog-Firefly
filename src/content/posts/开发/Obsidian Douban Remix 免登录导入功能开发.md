---
title: Obsidian Douban Remix 免登录导入功能开发
published: '2026-12-08'
description: 原有插件需要定期登录豆瓣网页端，且登录状态会不定期失效。参考其他开源项目，引入 Frodo 源，实现免网页端登录。
category: 开发
series: Obsidian 插件开发
slug: e9a291a9eb2b3b5f
image: ''
tags:
  - 开发
  - Obsidian
  - Obsidian-Douban
  - Frodo
  - PicGo
updated: '2026-12-08'
---

# 需求描述

原有插件需要定期登录豆瓣网页端，本身操作略有繁琐，且登录状态会不定期失效。希望参考其他开源项目，可以同样实现免登录检索豆瓣影音、书籍数据。

# 解决方案

## 免登录检索与翻页

通过 Frodo 检索电影、电视剧和书籍。影视查询使用 `/search/weixin`，书籍查询使用 `/search/book`。页码从 1 开始，Frodo 的 `start` 从 0 开始。每页 20 条时，第二页请求的偏移量为 20。

```ts
const start = (pageNum - 1) * pageSize;
const bookSearch = type === SupportType.book;
const response = await this.get<FrodoSearchResponse>(bookSearch ? "/search/book" : "/search/weixin", {
	q: query,
	start: String(start),
	count: String(pageSize),
});
```

| 搜索分类      | 数据来源  | 结果范围      |
| --------- | ----- | --------- |
| 电影        | Frodo | 电影和电视剧    |
| 电视剧       | Frodo | 电视剧       |
| 书籍        | Frodo | 书籍        |

Frodo 返回的搜索结果将 `allowsAnonymousPagination` 设为 `true`，弹窗据此允许未登录的用户翻页。公开请求默认使用内置应用凭据。支持 Obsidian 密钥库时，可以同时选择自定义 API Key 和签名密钥来替换默认值。

## 免登录导入条目

`DoubanFrodoSubjectLoader` 先读取公开详情，再按实际条目类型选择个人记录解析器。登录后可以从网页补充个人评分、短评、标签和收藏状态，个人记录读取失败时仍可保存公开详情。两种来源生成的条目共用笔记模板。

```ts
const subject = this.type === SupportType.book
	? await this.client.bookDetail(id)
	: await this.client.detail(id, this.type, context.settings.personNameMode);

const parser = this.getUserStateParser(subject);
subject.userState = await DoubanWebSubjectLoader.loadUserState(subject.id, context, parser);
return subject;
```

## 书籍出版日期与版本信息

网页详情兼容 `出版年:` 和 `出版时间:`，两种标签都映射到 `datePublished`。

```ts
['出版年:', 'datePublished'],
['出版时间:', 'datePublished'],
```

从 Frodo 导入书籍时，出版日期取自 `pubdate`。仅有年份或年月时，按对应期间的第一天生成模板日期。ISBN、原作名和装帧由豆瓣 App 的版本信息页补充，公开短评由条目的短评接口补充。补充请求失败时，对应字段留空，主详情仍可保存。

## PicGo 封面上传

`uploadClipboardFile()` 单独为 PicGo 上传请求设置 60 秒超时。上传失败时显示错误，笔记保留豆瓣原图地址。

```ts
const response = await HttpUtil.httpRequest(
	context.settings.pictureBedSetting.url, {}, context.plugin.settingsManager, {method: "post", timeoutMs: 60_000});
```

选用 PicGo 时，如果服务不可用，封面处理会提示错误并结束本次保存尝试。

```ts
if (!checked) {
	if (showError) {
		log.notice(i18nHelper.getMessage("picGoUnavailable"));
	}
	return;
}
```
