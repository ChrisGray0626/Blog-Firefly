import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "astro/zod";
import { glob } from "glob";
import matter from "gray-matter";
import { ENV_FILE_PATH, POSTS_DIR_PATH } from "./constants";
import { textSchema } from "./post-slug";
import type { BasePostRecord } from "./types";

const publishedSchema = z
	.union([z.date(), z.string().trim()])
	.transform((value) =>
		value instanceof Date ? value.toISOString().slice(0, 10) : value,
	)
	.pipe(z.iso.date({ message: "must be a valid YYYY-MM-DD date" }));

const optionalTextSchema = z.string().trim().optional().default("");
const tagsSchema = z.array(textSchema);

// 源稿和博客文件都按这组字段比较，updated 只在写入时生成。
const syncFrontmatterSchema = z.object({
	title: textSchema,
	published: publishedSchema,
	description: optionalTextSchema,
	category: textSchema,
	series: optionalTextSchema,
	slug: textSchema,
	image: optionalTextSchema,
	tags: tagsSchema.default([]),
});

// 把 Obsidian 的 blog_* 属性转换成 Firefly 使用的字段名。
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

type SyncPost = BasePostRecord & {
	frontmatter: z.output<typeof syncFrontmatterSchema>;
};

type PostChange = {
	filePath: string;
	content: string;
	kind: "created" | "updated";
};

type ParsedMatterFile = {
	filePath: string;
	matterFile: ReturnType<typeof matter>;
};

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const { values } = parseArgs({
		// parseArgs 要求字符串参数有值，用空字符串表示默认仓库。
		args: args.map((arg, index) => {
			const next = args[index + 1];
			return arg === "--vault" && (next === undefined || next.startsWith("-"))
				? "--vault="
				: arg;
		}),
		options: {
			file: { type: "string" },
			vault: { type: "string" },
		},
	});
	const { file, vault } = values;
	if (file !== undefined && vault !== undefined) {
		throw new Error("Choose either --file or --vault.");
	}

	console.log("Reading source posts...");
	const sourcePaths = file === undefined ? await findVaultPosts(vault) : [file];
	const sourcePostsBySlug = await readPostsBySlug(sourcePaths, "source");
	if (file !== undefined && sourcePostsBySlug.size === 0) {
		throw new Error(`The article must set blog: true: ${file}`);
	}

	console.log("Reading target posts...");
	// 单篇发布也要读取全部博客文章，才能找到原文件并检查冲突。
	const targetPostsBySlug = await readTargetPosts();
	// 写入第一篇前，先检查整批文章是否有路径冲突。
	const changes = planPostChanges(
		sourcePostsBySlug,
		targetPostsBySlug,
		buildCurrentDate(),
	);
	await writePostChanges(changes);

	const created = changes.filter((change) => change.kind === "created").length;
	const updated = changes.length - created;
	const unchanged = sourcePostsBySlug.size - changes.length;
	console.log(
		`Created: ${created}, updated: ${updated}, unchanged: ${unchanged}.`,
	);
}

async function findVaultPosts(vaultPath = ""): Promise<string[]> {
	if (!vaultPath && existsSync(ENV_FILE_PATH)) {
		process.loadEnvFile(ENV_FILE_PATH);
	}

	const vaultRoot = vaultPath || process.env.OBSIDIAN_VAULT_ROOT?.trim();
	if (!vaultRoot) {
		throw new Error(
			`Please pass --vault or set OBSIDIAN_VAULT_ROOT in ${ENV_FILE_PATH}.`,
		);
	}

	if (!(await fs.stat(vaultRoot)).isDirectory()) {
		throw new Error(`The vault path must be a directory: ${vaultRoot}`);
	}
	return glob("**/*.md", {
		absolute: true,
		cwd: vaultRoot,
		ignore: [".obsidian/**", ".trash/**"],
		nodir: true,
	});
}

async function readTargetPosts(): Promise<Map<string, SyncPost>> {
	const filePaths = await glob("**/*.{md,mdx}", {
		absolute: true,
		cwd: POSTS_DIR_PATH,
		nodir: true,
	});
	return readPostsBySlug(filePaths, "target");
}

async function readPostsBySlug(
	filePaths: string[],
	side: "source" | "target",
): Promise<Map<string, SyncPost>> {
	const isSource = side === "source";
	const schema = isSource ? sourceFrontmatterSchema : syncFrontmatterSchema;
	const slugName = isSource ? "blog_slug" : "post slug";
	const matterFiles = await readMatterFiles(filePaths);
	const postsBySlug = new Map<string, SyncPost>();
	for (const { filePath, matterFile } of matterFiles) {
		// 源稿需要布尔值 true 的发布标记，博客目录里的文章都参与匹配。
		if (isSource && matterFile.data.blog !== true) {
			continue;
		}

		const frontmatter = schema.safeParse(matterFile.data);
		if (!frontmatter.success) {
			throw new Error(formatFrontmatterError(filePath, frontmatter.error));
		}

		const { slug } = frontmatter.data;
		const existingPost = postsBySlug.get(slug);
		if (existingPost) {
			throw new Error(
				`Duplicate ${slugName} "${slug}":\n${existingPost.filePath}\n${filePath}`,
			);
		}
		postsBySlug.set(slug, {
			content: matterFile.content,
			filePath,
			frontmatter: frontmatter.data,
		});
	}
	return postsBySlug;
}

async function readMatterFiles(
	filePaths: string[],
): Promise<ParsedMatterFile[]> {
	const matterFiles: ParsedMatterFile[] = [];
	const batchSize = 32;
	for (let index = 0; index < filePaths.length; index += batchSize) {
		const batch = filePaths.slice(index, index + batchSize);
		const parsedBatch = await Promise.all(
			batch.map(async (filePath) => {
				try {
					const markdown = await fs.readFile(filePath, "utf8");
					// Frontmatter 只用作文章属性，禁用 JavaScript 引擎。
					const matterFile = matter(markdown.replaceAll("\r\n", "\n"), {
						engines: {
							javascript: (): never => {
								throw new Error("Executable frontmatter is not supported.");
							},
						},
					});
					return { filePath, matterFile };
				} catch (error) {
					const reason = error instanceof Error ? error.message : String(error);
					throw new Error(`Failed to read post: ${filePath}\n${reason}`, {
						cause: error,
					});
				}
			}),
		);
		matterFiles.push(...parsedBatch);
	}
	return matterFiles;
}

function planPostChanges(
	sourcePostsBySlug: ReadonlyMap<string, SyncPost>,
	targetPostsBySlug: ReadonlyMap<string, SyncPost>,
	currentDate: string,
): PostChange[] {
	const slugsByPostPath = new Map<string, string>();
	for (const [slug, post] of targetPostsBySlug) {
		slugsByPostPath.set(post.filePath, slug);
	}

	const changes: PostChange[] = [];
	for (const [slug, post] of sourcePostsBySlug) {
		const existingPost = targetPostsBySlug.get(slug);
		if (existingPost && !hasPostChanged(post, existingPost)) {
			continue;
		}

		// 相同 slug 复用原路径，新文章才用分类和标题生成路径。
		const filePath = existingPost?.filePath ?? buildPostFilePath(post);
		const occupyingSlug = slugsByPostPath.get(filePath);
		if (occupyingSlug && occupyingSlug !== slug) {
			throw new Error(
				`Post path is already used by slug "${occupyingSlug}": ${filePath}`,
			);
		}
		// 把本次计划使用的路径也加入索引，以检查同批来稿之间的冲突。
		slugsByPostPath.set(filePath, slug);

		const frontmatter = {
			...post.frontmatter,
			// 首次同步使用发布日期，已有文章的变更使用本次同步日期。
			updated: existingPost ? currentDate : post.frontmatter.published,
		};
		changes.push({
			filePath,
			// 以 content 传入正文，避免开头的 --- 被当成 Frontmatter。
			content: matter.stringify({ content: post.content }, frontmatter),
			kind: existingPost ? "updated" : "created",
		});
	}
	return changes;
}

async function writePostChanges(changes: PostChange[]): Promise<void> {
	for (const { filePath, content } of changes) {
		await fs.mkdir(path.dirname(filePath), { recursive: true });
		await fs.writeFile(filePath, content, "utf8");
	}
}

function hasPostChanged(sourcePost: SyncPost, targetPost: SyncPost): boolean {
	// 序列化会补上末尾换行，比较时忽略这一个换行的差异。
	const sourceBody = sourcePost.content.replace(/\n$/, "");
	const targetBody = targetPost.content.replace(/\n$/, "");
	return (
		sourceBody !== targetBody ||
		JSON.stringify(sourcePost.frontmatter) !==
			JSON.stringify(targetPost.frontmatter)
	);
}

function buildCurrentDate(): string {
	const now = new Date();
	const year = now.getFullYear();
	const month = String(now.getMonth() + 1).padStart(2, "0");
	const day = String(now.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

function buildPostFilePath(post: SyncPost): string {
	const { category, title } = post.frontmatter;
	const segments = `${category}/${title}.md`.split("/");
	if (
		segments.some(
			(segment) =>
				!segment || segment.startsWith(".") || segment.includes("\\"),
		)
	) {
		throw new Error(
			`Invalid post path for ${post.filePath}: ${category}/${title}.md`,
		);
	}
	return path.join(POSTS_DIR_PATH, ...segments);
}

function formatFrontmatterError(filePath: string, error: z.ZodError): string {
	const issues = error.issues
		.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
		.join("\n");
	return `Invalid blog frontmatter: ${filePath}\n${issues}`;
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
});
