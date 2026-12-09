---
title: Obsidian Kanban Bases View 卡片排序功能开发
published: '2026-08-21'
description: Kanban Bases View 新增可选属性 Card order，支持在同列、跨列和跨泳道拖动后将卡片序号写回笔记，用以显式保存卡片顺序。
category: 开发
series: Obsidian 插件开发
slug: 04fe8e2f6415ee6e
image: ''
tags:
  - 开发
  - Obsidian
  - Kanban-Bases-View
updated: '2026-12-09'
---

# 需求描述

Obsidian Bases 可以通过 Sort 设置卡片的查询顺序，但原生 Card 视图不支持通过拖动任意调整卡片顺序；原生 Kanban 视图支持拖动但不支持自定义卡片顺序字段，且原生 Kanban 视图没有合适的二次开发方案。

Kanban Bases View 原本支持拖动卡片，但顺序保存在内置配置中，无法显式指定。

本次开发的目标是新增一个可选的自定义顺序属性，用以显式保存卡片顺序。

# 功能设计

## 新增可选的 Card order 属性

视图设置中的 `Card order` 位于 `Swimlane sort` 下方。选择笔记属性后，该属性用于读取与写回卡片顺序。清除选择后，视图重新使用隐式排序规则，已写入笔记的序号和原有 `cardOrders` 分别保留。

```ts
{
	displayName: 'Card order',
	type: 'property',
	key: 'cardOrderProperty',
	filter: (prop: string) => prop.startsWith('note.'),
	placeholder: 'Select an order property',
},
```

`loadConfig()` 使用 `getAsPropertyId()` 取得 `note.rank` 这类 Bases 属性 ID。写入笔记时通过 `parsePropertyId()` 取得字段名 `rank`。

## 校验显式属性

Card order 必须是可写的 `note.*` 属性，并且不能与 Group by 或 Swimlane by 使用同一属性。否则重新编号可能改变卡片所属的列或泳道，插件会停止渲染并显示配置错误。

```ts
const cardOrderPropertyId = this.cardOrderPropertyId;
// Renumbering writes to notes and must leave the grouping properties intact.
if (
	cardOrderPropertyId &&
	(!cardOrderPropertyId.startsWith('note.') ||
		cardOrderPropertyId === this.groupByPropertyId ||
		cardOrderPropertyId === this.swimlaneByPropertyId)
) {
	this.fullReset();
	this.containerEl.createDiv({
		text: EMPTY_STATE_MESSAGES.CARD_ORDER_PROPERTY_INVALID,
		cls: CSS_CLASSES.EMPTY_STATE,
	});
	return;
}
```

## 按显式序号排列卡片

显式属性接受有限数字和可转换为有限数字的字符串，按数值升序排列。空值和无效值排在已有序号之后。序号相同的卡片保留 Bases 查询中的相对顺序。

```ts
function readCardOrder(value: unknown): number | null {
	if (typeof value === 'number') return Number.isFinite(value) ? value : null;
	if (typeof value !== 'string' || value.trim() === '') return null;
	const order = Number(value);
	return Number.isFinite(order) ? order : null;
}

/** Sort one cell by numeric rank. Unranked cards come last and ties keep query order. */
export function sortByCardOrder(entries: BasesEntry[], propertyId: BasesPropertyId): BasesEntry[] {
	return entries
		.map((entry) => {
			const value = entry.getValue(propertyId);
			const order = value instanceof NumberValue || value instanceof StringValue ? readCardOrder(value.toString()) : null;
			return { entry, order };
		})
		.sort((a, b) => {
			if (a.order === b.order) return 0;
			return (a.order ?? Infinity) - (b.order ?? Infinity);
		})
		.map(({ entry }) => entry);
}
```

启用泳道后，每个「泳道 × 列」单元格独立排序。例如，高优先级和低优先级泳道的「待办」列都可以各有一张序号为 1 的卡片。列和泳道本身的显示顺序分别由 Column sort 和 Swimlane sort 控制。

## 拖动后写回显式序号

在同一单元格内拖动且卡片位置发生变化时，`handleCardDrop()` 按放手后的 DOM 顺序读取可见卡片路径。`getCardOrderUpdates()` 在这一刻确定文件和目标序号，再把写入加入队列。编号从 1 开始，范围是受影响单元格内的可见卡片。筛选隐藏的卡片保留原有序号，取消筛选后遇到并列序号时按查询顺序显示。

跨列或跨泳道时，先将移动卡片的新分组和目标序号写入同一次 frontmatter 更新，再重新编号来源单元格和目标单元格的其余可见卡片。`skipPath` 跳过已写入的移动卡片，同时保留它在目标单元格中的位置。

```ts
if (orderProperty !== null) {
	const targetPaths = getColumnPaths(evt.to);
	// Save the moved card's rank with its new grouping in one frontmatter update.
	properties[orderProperty] = targetPaths.indexOf(entryPath) + 1;
	const updates = [
		...this.getCardOrderUpdates(getColumnPaths(evt.from)),
		...this.getCardOrderUpdates(targetPaths, entryPath),
	];
	return this.saveExplicitCardOrder(orderProperty, updates, () => this.updateMovedCard(entry.file, properties));
}
```

第一次拖动写入笔记后，Bases 查询可能仍保留旧序号。因此，`Vault.process` 在原子更新回调中读取文件当前内容，再判断是否需要写入。序号已正确时直接返回原文，保留注释、排版和换行。需要修改时再使用 Obsidian 的 YAML 工具重新序列化 frontmatter。

```ts
export function updateCardOrderContent(content: string, propertyName: string, order: number): string {
	const info = getFrontMatterInfo(content);
	const frontmatter: unknown = info.exists ? (parseYaml(info.frontmatter) ?? {}) : {};
	if (!isFrontmatterRecord(frontmatter)) {
		throw new Error('Card order requires a frontmatter mapping');
	}
	if (readCardOrder(frontmatter[propertyName]) === order) return content;
	const updated = stringifyYaml({ ...frontmatter, [propertyName]: order });
	return info.exists ? content.slice(0, info.from) + updated + content.slice(info.to) : `---\n${updated}---\n${content}`;
}
```

每个看板按拖动发生的先后顺序处理写入。同一次拖动涉及的其他笔记可以并行更新。`writeCardOrders()` 用 `Promise.allSettled()` 等待同一批写入全部结束，再报告失败，避免上一批尚未结束的写入覆盖下一次拖动的序号。

```ts
private saveExplicitCardOrder(
	property: string,
	updates: CardOrderUpdate[],
	moveCard?: () => Promise<void>,
): Promise<void> {
	const write = this.cardOrderWrites.then(moveCard).then(() => writeCardOrders(this.app.vault, property, updates));
	// Keep later drops queued while reporting this drop's failure to its caller.
	this.cardOrderWrites = write.catch(() => {});
	return write;
}
```

## Base Sort 与拖动顺序的优先级

选择 Card order 后，笔记序号优先于 Base Sort，同一单元格内的拖动可以写回序号。未选择 Card order 时，启用了 Base Sort 的视图按查询顺序显示，同格拖动会提示先清除 Sort。清除 Sort 后，视图使用已保存的手动顺序。
