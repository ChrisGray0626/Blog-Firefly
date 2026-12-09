---
title: cross-seed 自动辅种方案构建
published: '2026-12-08'
description: 早期的部分非 PT 站资源，在 PT 站有对应的种子，希望能够自动化构建辅种。通过 cross-seed，成功实现多站点硬链接自动辅种。
category: 开发
series: ''
slug: 0a44390da7050857
image: ''
tags:
  - 开发
  - cross-seed
updated: '2026-12-08'
---

# 需求描述

在拥有 PT 站账号前。NAS 中已有其他渠道下载获取的影音资源。其中部分资源在 PT 站中应当是有对应的种子的。但人工难以直接筛选与构建辅种。希望通过特定工具实现自动化构建辅种。

# 解决方案

## 接入 Jackett

站点认证由 Jackett 管理，在 Jackett 中配置 PT 站，cross-seed 使用各站独立的 Torznab 地址：

单站地址格式：

```text
http://127.0.0.1:9117/api/v2.0/indexers/ptcafe/results/torznab/api?apikey=JACKETT_API_KEY
```

将 qBittorrent 连接地址和 PT 站的 Torznab 地址写入 `{BASE_DIR}/docker/cross-seed/config/private.json` 的 `qbittorrentUrl` 、 `torznab` 字段。

## 部署容器

创建 `{BASE_DIR}/docker/cross-seed/compose.yaml`：

```yaml
services:
  cross-seed:
    image: ghcr.io/cross-seed/cross-seed:6.13.9
    container_name: cross-seed
    user: "296984:296984"
    network_mode: host
    environment:
      TZ: Asia/Shanghai
    volumes:
      - {BASE_DIR}/docker/cross-seed/config:/config
      - {BASE_DIR}/Media:{BASE_DIR}/Media
    command: daemon
    restart: unless-stopped
```

媒体来源和硬链接目标整体挂载到相同路径，确保容器与下载器看到的路径一致，并能在同一挂载内建立硬链接。

```text
{BASE_DIR}/Media/
├── Movie/       # 电影目录
├── TV Show/     # 剧集目录
└── CrossSeed/   # 辅种硬链接目录
```

## 配置媒体检索

cross-seed 从电影、电视剧和音乐目录发现本地资源，通过 Jackett 搜索可辅种的种子。匹配成功后，cross-seed 按目标种子的文件布局创建硬链接，将任务注入 qBittorrent，并在校验完成后判断是否自动开始做种。

### 配置文件

`config/config.js` 加载同目录的 `config.template.cjs` ，再覆盖本机参数。 `private.json` 提供 Jackett 的 Torznab 地址和 qBittorrent 连接信息。

```js
"use strict";

const defaults = require("./config.template.cjs");
const privateConfig = require("./private.json");

module.exports = {
  ...defaults,
  torznab: privateConfig.torznab,
  torrentClients: [privateConfig.qbittorrentUrl],
  host: "0.0.0.0",
  port: 2468,
  useClientTorrents: false,
  torrentDir: null,
  dataDirs: [
    "{BASE_DIR}/Media/Movie",
    "{BASE_DIR}/Media/TV Show",
    "{BASE_DIR}/Media/Music",
  ],
  maxDataDepth: 3,
  linkDirs: ["{BASE_DIR}/Media/CrossSeed"],
  linkType: "hardlink",
  linkCategory: "cross-seed-link",
  flatLinking: false,
  matchMode: "partial",
  fuzzySizeThreshold: 0.02,
  // 由本机启动补丁应用于定时注入。
  ignoreTitles: true,
  skipRecheck: false,
  autoResumeMaxDownload: 0,
  ignoreNonRelevantFilesToResume: false,
  seasonFromEpisodes: 1,
  includeSingleEpisodes: true,
  includeNonVideos: true,
  action: "inject",
  delay: 30,
  searchLimit: 200,
  searchCadence: "1 day",
  rssCadence: "30 minutes",
  excludeRecentSearch: "7 days",
  excludeOlder: "35 days",
};
```

### 连接与扫描范围

| 参数                      | 当前值                                                                    | 说明                                                          |
| ----------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------- |
| `torznab`               | `privateConfig.torznab`                                                | 从 `private.json` 读取七个站点的 Jackett Torznab 地址，用于主动搜索和 RSS 匹配。 |
| `torrentClients`        | `[privateConfig.qbittorrentUrl]`                                       | 连接 qBittorrent，查询已有任务并管理辅种任务的注入、校验和恢复。                      |
| `useClientTorrents`     | `false`                                                                | qBittorrent 的现有任务不作为搜索来源。                                   |
| `dataDirs`              | `{BASE_DIR}/Media/Movie`、`{BASE_DIR}/Media/TV Show`、`{BASE_DIR}/Media/Music` | 从电影、电视剧和音乐目录发现本地搜索候选。                                       |
| `maxDataDepth`          | `3`                                                                    | 从各扫描根目录向下最多三层生成候选，可覆盖「剧名／季目录／单集文件」的结构。                      |
| `includeNonVideos`      | `true`                                                                 | 允许音乐等以非视频文件为主的候选参与匹配，对三个扫描目录均生效。                            |
| `includeSingleEpisodes` | `true`                                                                 | 搜索独立单集。目录扫描中已识别为季包一部分的单集仍按季处理。                              |

### 匹配、硬链接与注入

| 参数                      | 当前值                            | 说明                                                |
| ----------------------- | ------------------------------ | ------------------------------------------------- |
| `matchMode`             | `partial`                      | 支持文件改名和目录布局差异，也可匹配本地缺少 NFO、字幕等少量文件的种子。            |
| `ignoreTitles`          | `true`                         | 本机启动补丁使定时注入在重试已保存的种子时跳过标题相似度检查。主动搜索和文件校验仍按各自规则执行。 |
| `linkDirs`              | `["{BASE_DIR}/Media/CrossSeed"]` | 在此目录中按目标种子的文件布局建立硬链接，供 qBittorrent 读取。            |
| `skipRecheck`           | `false`                        | 注入后由 qBittorrent 执行文件校验。                          |
| `autoResumeMaxDownload` | `0`                            | 校验后仅在剩余下载量为 0 字节时自动恢复任务。有缺失数据的任务保持暂停。             |

### 搜索调度

| 参数                    | 当前值       | 说明                                           |
| --------------------- | --------- | -------------------------------------------- |
| `searchLimit`         | `200`     | 每站每批最多执行 200 个唯一主动查询。相同查询会去重，超出额度的候选留待后续批次。  |
| `excludeRecentSearch` | `7 days`  | 同一资源在同一站成功查询后，7 天内跳过该站的重复主动查询。失败的请求可在后续批次重试。 |
| `excludeOlder`        | `35 days` | 按站点记录计算，首次搜索超过 35 天后退出常规主动复搜。RSS 匹配继续运行。     |
