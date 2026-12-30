/**
 * todo: this is only for native documents (md), will need to be expanded and seperated for
 * ^ okay the time has come
 *
 * I kind of need to create a parent Doc type, and let shit do whatever under that.
 * No matter what I do, it will need a registry for Doc => Svelte Component for a given page.
 * No good way around it, and there *is* already a registry-ish for view faces so I need to not
 * write some garbage if possible.
 *
 *
 * handling other document types including virtual documents
 *
 * for history handling, I can't simply do it on save because watcher + recc can send updates from
 * disk that do not trigger saves, so I need maybe an authoritative flag
 *
 * --- 2026-10-04 --- [daniel]
 * "I kind of need to create a parent Doc type, and let shit do whatever under that."
 * done.
 * this file is now just the markdown implementation built on Doc in Doc.ts
 *
 *
 */

// ── Imports ──────────────────────────────────────────────────────────────────────────

// External
import { v4 as uuidv4 } from 'uuid';
import { exists, readTextFile } from '@tauri-apps/plugin-fs';
import { invoke } from '@tauri-apps/api/core';
import * as yaml from 'js-yaml';

// Internal
import { select, execute } from '#lib/services/db.js';
import {
	addChangeHistory,
	historyGen,
	removeHistory,
	retargetHistory,
	settleHistory
} from '#lib/services/history.js';
import { sanitizeSegment } from '#lib/util/paths.js';
import { plan, takePlanned } from '#lib/services/plan.svelte.js';
import { creationSource, defaultNoteDir, noteSelfWrite, type Source } from './Source';
import Tag, { tagSlug } from './Tag';
import Doc, { type DocumentRow } from './Doc';

// ── Interfaces ───────────────────────────────────────────────────────────────────────

const FENCE_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/;

function yamlErrorText(e: unknown): string {
	const err = e as { reason?: string; message?: string; mark?: { line?: number } };
	const reason = err?.reason ?? err?.message ?? 'invalid YAML';
	const line = err?.mark?.line;
	return typeof line === 'number' ? `${reason} (line ${line + 2})` : reason;
}

function stemOf(relPath: string): string {
	return relPath.slice(relPath.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
}

function dirOf(relPath: string): string {
	return relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : '';
}

function validDate(v: unknown): Date | undefined {
	if (v === null || v === undefined || v === '') return undefined;
	const d = new Date(v as string | number | Date);
	return isNaN(d.getTime()) ? undefined : d;
}

export interface DocumentFrontmatter {
	id: string;
	tags: string[];
	updated_at?: Date;
	created_at?: Date;

	[key: string]: any; // flattened .properties
}

/**
 * Document Handle
 *
 * Provides a stable interface for interacting with a doc on disk,
 * while maintaining data sync between the disk, db, and delta history.
 *
 */
export type ReadErrorKind =
	| 'source_missing'
	| 'source_permission'
	| 'not_found'
	| 'permission'
	| 'locked'
	| 'invalid_data'
	| 'other';

const READ_ERROR_KINDS: ReadErrorKind[] = [
	'source_missing',
	'source_permission',
	'not_found',
	'permission',
	'locked',
	'invalid_data'
];

export function readErrorKind(e: unknown): ReadErrorKind {
	const kind = (e as { kind?: string } | null)?.kind;
	return READ_ERROR_KINDS.find((k) => k === kind) ?? 'other';
}

class MarkdownHandle extends Doc {
	private hasFile = true;
	private unlisted = false;
	private static unopened = new Set<string>();

	frontmatterError: string | null = null;
	private bodyIsFile = false;
	private fileDates = { created: false, updated: false };

	constructor(row: DocumentRow, source: Source) {
		if (row.document_type !== 'md') {
			throw new Error(
				`you dumbass, ${row.document_type} is an unsupported document type for markdown. \ndoc id is this: ${row.id}, figure it out.`
			);
		}
		super(row, source);
	}

	static async create(
		source: Source,
		title: string,
		relPath: string,
		groupIds: string[] = [],
		properties: Record<string, unknown> = {},
		id = uuidv4()
	): Promise<MarkdownHandle> {
		// insert new doc stub
		await execute(
			`INSERT INTO documents (id, source_id, rel_path, title, properties)
             VALUES (?1, ?2, ?3, ?4, ?5)`,
			[id, source.id, relPath, title, JSON.stringify(properties)]
		);
		// reselect for db defaults
		const [row] = await select<DocumentRow>(
			`SELECT *
             FROM documents
             WHERE id = ?1`,
			[id]
		);

		const doc = new MarkdownHandle(row, source);
		doc.hasFile = false;
		if (groupIds.length > 0) {
			doc.tags = await Tag.fromIDs(groupIds);
		}
		return doc;
	}

	/** Is there a live (non-deleted) document at this path in the source? */
	static async pathExists(sourceId: string, relPath: string): Promise<boolean> {
		const [row] = await select<{ c: number }>(
			`SELECT COUNT(*) as c
             FROM documents
             WHERE source_id = ?1
               AND rel_path = ?2
               AND deleted_at IS NULL`,
			[sourceId, relPath]
		);
		return (row?.c ?? 0) > 0;
	}

	static async pathTaken(source: Source, relPath: string): Promise<boolean> {
		if (await MarkdownHandle.pathExists(source.id, relPath)) return true;
		return exists(`${source.path}/${relPath}`);
	}

	static async uniqueRelPath(source: Source, dir: string, base: string): Promise<string> {
		let candidate = dir ? `${dir}/${base}.md` : `${base}.md`;
		let n = 2;
		while (await MarkdownHandle.pathTaken(source, candidate)) {
			candidate = dir ? `${dir}/${base} ${n}.md` : `${base} ${n}.md`;
			n++;
		}
		return candidate;
	}

	static async createFromTitle(
		source: Source,
		opts: {
			title: string;
			id?: string;
			dir?: string;
			groupIds?: string[];
			properties?: Record<string, unknown>;
			body?: string;
			draft?: boolean;
		}
	): Promise<MarkdownHandle> {
		const base = sanitizeSegment(opts.title) || 'Untitled';
		const dir = opts.dir || defaultNoteDir(source);
		const relPath = await MarkdownHandle.uniqueRelPath(source, dir, base);
		// Title must match the de-duplicated filename (e.g. "Untitled 2"), not the
		// requested title, or two files end up sharing one title in the UI
		const title = relPath.split('/').pop()!.replace(/\.md$/i, '');
		const { properties, planned } = takePlanned(opts.properties ?? {});
		const doc = await MarkdownHandle.create(
			source,
			title,
			relPath,
			opts.groupIds ?? [],
			properties,
			opts.id
		);
		if (base === 'Untitled') MarkdownHandle.unopened.add(doc.id);
		if (opts.draft && !opts.body) {
			doc.hasFile = false;
		} else {
			await doc.saveContent(opts.body ?? '');
		}
		if (planned) await plan.set(doc.id, planned);
		return doc;
	}

	static draftAt(source: Source, relPath: string): MarkdownHandle {
		const now = Date.now();
		const doc = new MarkdownHandle(
			{
				id: uuidv4(),
				source_id: source.id,
				document_type: 'md',
				rel_path: relPath,
				title: relPath.split('/').pop()!.replace(/\.md$/i, ''),
				created_at: now,
				updated_at: now,
				accessed_at: now,
				mtime: null,
				deleted_at: null,
				properties: '{}'
			},
			source
		);
		doc.hasFile = false;
		doc.unlisted = true;
		return doc;
	}

	private async list(): Promise<void> {
		this.unlisted = false;
		try {
			await execute(
				`INSERT INTO documents (id, source_id, rel_path, title, properties)
             VALUES (?1, ?2, ?3, ?4, ?5)`,
				[this.id, this.source.id, this._relPath, this.title, JSON.stringify(this.properties)]
			);
		} catch (e) {
			this.unlisted = true;
			throw e;
		}
	}

	static async createDraft(): Promise<MarkdownHandle | null> {
		const source = await creationSource();
		if (!source) return null;
		return MarkdownHandle.createFromTitle(source, { title: 'Untitled', draft: true });
	}

	// ── Groups ───────────────────────────────────────────────────────────────────────

	async fetchTags(): Promise<void> {
		await this.refreshMetaFromDisk();
	}

	async setTags(slugs: string[]): Promise<void> {
		await this.ensureFile();
		await invoke('set_document_tags', {
			id: this.id,
			sourceId: this.source.id,
			relPath: this._relPath,
			tags: [...new Set(slugs.map(tagSlug).filter(Boolean))]
		});
		await this.fetchTags();
	}

	// ── Serialization ────────────────────────────────────────────────────────────────

	private ownedKeys(): Record<string, unknown> {
		const tags = this.tags.map((t) => t.slug);
		return {
			...(tags.length ? { tags } : {}),
			...(this.fileDates.created ? { created_at: this.createdAt } : {}),
			...this.properties
		};
	}

	private async patchFor(
		rebuild: boolean,
		body: string,
		extra: Record<string, unknown> = {}
	): Promise<Record<string, unknown> | null> {
		if (this.frontmatterError && !rebuild) return null;
		const patch: Record<string, unknown> = {
			...(rebuild || !this.hasFile ? this.ownedKeys() : {}),
			...extra
		};
		if (rebuild && Array.isArray(patch.tags)) {
			const inText = new Set((await invoke<string[]>('body_tags', { body })).map(tagSlug));
			const tags = patch.tags.filter((t: string) => !inText.has(t));
			if (tags.length) patch.tags = tags;
			else delete patch.tags;
		}
		if (this.fileDates.updated) patch.updated_at = this.updatedAt;
		return Object.keys(patch).length ? patch : null;
	}

	/**
	 * Parse a raw file string into { frontmatter, body }
	 *
	 * todo: probably want to extract tags from body for obsid compat
	 */
	static stripFence(raw: string): string {
		const match = raw.match(FENCE_RE);
		return match ? match[2] : raw;
	}

	private static readTags(value: unknown): string[] {
		const items = Array.isArray(value)
			? value
			: typeof value === 'string'
				? value.split(/[\s,]+/)
				: [];
		return items
			.filter((t): t is string => typeof t === 'string')
			.map((t) => t.replace(/^#/, ''))
			.filter(Boolean);
	}

	static deserialize(raw: string): {
		frontmatter: DocumentFrontmatter | null;
		body: string;
		error: string | null;
	} {
		const match = raw.match(FENCE_RE);
		if (!match) return { frontmatter: null, body: raw, error: null };

		let parsed: Record<string, any>;
		try {
			const loaded = yaml.load(match[1], { schema: yaml.CORE_SCHEMA });
			parsed = loaded && typeof loaded === 'object' ? (loaded as Record<string, any>) : {};
		} catch (e) {
			return { frontmatter: null, body: raw, error: yamlErrorText(e) };
		}
		const { tag, tags, ...rest } = parsed;
		const frontmatter: DocumentFrontmatter = {
			...rest,
			id: parsed.id ?? '',
			tags: MarkdownHandle.readTags(tags ?? tag),
			created_at: validDate(parsed.created_at),
			updated_at: validDate(parsed.updated_at)
		};

		return { frontmatter, body: match[2], error: null };
	}

	// ── Fs ───────────────────────────────────────────────────────────────────────────

	/**
	 * Read file from disk, parse frontmatter, return contents
	 */
	async loadContent(passive = false): Promise<string> {
		// console.debug('=== PROPS ===');
		// console.debug(this.properties);

		await settleHistory(this.id);
		const gen = historyGen(this.id);
		let raw: string;
		try {
			raw = await invoke<string>('read_document', {
				sourceId: this.source.id,
				relPath: this._relPath
			});
		} catch (e) {
			if (!this.hasFile && readErrorKind(e) === 'not_found') return '';
			throw e;
		}
		this.hasFile = true;
		const { frontmatter, body, error } = MarkdownHandle.deserialize(raw);
		this.frontmatterError = error;
		this.bodyIsFile = !!error;

		await this.adoptFrontmatter(frontmatter, !!error);

		if (!passive) await this.engage(body, gen);
		return body;
	}

	async engage(body: string, gen?: number): Promise<void> {
		if (this.unlisted) return;
		this.recordHistory(body, gen);
		await this.markAccessed();
	}

	private recordHistory(body: string, gen?: number): void {
		addChangeHistory(this, body, gen).catch((e) => console.error('history record failed', e));
	}

	private async snapshot(body?: string): Promise<void> {
		if (!this.hasFile) return;
		try {
			if (body === undefined) {
				const raw = await invoke<string>('read_document', {
					sourceId: this.source.id,
					relPath: this._relPath
				});
				body = MarkdownHandle.stripFence(raw);
			}
			await addChangeHistory(this, body);
		} catch (e) {
			console.error('history snapshot failed', e);
		}
	}

	/**
	 * Save document content to disk,,, and some more.
	 * todo
	 * 1. Save to disk + update relevant metadata in db
	 * ON SUCCESS:
	 * 2. Update version history (via automerge updateText)
	 * ALL GOOD:
	 * 3. Trigger FTS reindexing, in the background, don't wait for it.
	 */
	private async refreshMetaFromDisk(): Promise<void> {
		let raw: string;
		try {
			raw = await readTextFile(`${this.source.path}/${this._relPath}`);
		} catch {
			return;
		}
		const { frontmatter, error } = MarkdownHandle.deserialize(raw);
		this.frontmatterError = error;
		await this.adoptFrontmatter(frontmatter, !!error);
	}

	private async adoptFrontmatter(
		frontmatter: DocumentFrontmatter | null,
		broken: boolean
	): Promise<void> {
		if (!frontmatter) {
			this.fileDates = { created: false, updated: false };
			if (!broken) this.tags = [];
			return;
		}
		const { id: _id, tags, created_at, updated_at, ...remaining } = frontmatter;
		this.fileDates = { created: created_at !== undefined, updated: updated_at !== undefined };
		if (created_at) this.createdAt = created_at;
		if (updated_at) this.updatedAt = updated_at;
		this.properties = remaining;
		this.tags = await Tag.fromSlugs(tags);
	}

	async saveContent(
		body: string,
		opts: {
			rebuildFrontmatter?: boolean;
			unit?: { key: string; values: Record<string, unknown> };
			dropUnit?: string;
		} = {}
	): Promise<void> {
		if (this.unlisted) {
			if (!body.trim()) return;
			await this.list();
		}
		const gen = historyGen(this.id);
		await this.refreshMetaFromDisk(); // this is hmm possibly not needed
		if (opts.unit) {
			const views = (this.properties.views ?? {}) as Record<string, unknown>;
			this.properties = {
				...this.properties,
				views: { ...views, [opts.unit.key]: opts.unit.values }
			};
		}
		if (opts.dropUnit) {
			const { [opts.dropUnit]: _dropped, ...views } = (this.properties.views ?? {}) as Record<
				string,
				unknown
			>;
			const { views: _views, ...rest } = this.properties;
			this.properties = Object.keys(views).length ? { ...rest, views } : rest;
		}
		this.updatedAt = new Date();
		const rebuild = !!opts.rebuildFrontmatter || !!opts.dropUnit;
		const whole = this.bodyIsFile && !rebuild;
		const patch = whole
			? null
			: await this.patchFor(rebuild, body, opts.unit && { views: this.properties.views });
		const mtime = await invoke<number>('write_document', {
			sourceId: this.source.id,
			relPath: this._relPath,
			body,
			patch,
			rebuild: rebuild || whole,
			updatedAt: this.updatedAt.getTime(),
			create: !this.hasFile
		});
		noteSelfWrite(this.source.id, this._relPath, mtime);
		this.hasFile = true;
		if (rebuild && patch) this.bodyIsFile = false;
		this.recordHistory(body, gen);
	}

	async restore(body: string, overwrite: boolean): Promise<void> {
		if (this.deletedAt) return this.revive(body);
		this.hasFile = overwrite;
		await this.saveContent(body, { rebuildFrontmatter: true });
	}

	// bring back from the dead!
	private async revive(body: string): Promise<void> {
		const wanted = this._relPath;
		const base = wanted.split('/').pop()!.replace(/\.md$/i, '');
		const relPath = (await MarkdownHandle.pathTaken(this.source, wanted))
			? await MarkdownHandle.uniqueRelPath(this.source, dirOf(wanted), base)
			: wanted;
		this.updateLocation(this.source, relPath, relPath.split('/').pop()!.replace(/\.md$/i, ''));
		this.updatedAt = new Date();
		await invoke('restore_document', {
			sourceId: this.source.id,
			id: this.id,
			relPath,
			body,
			patch: await this.patchFor(true, body),
			updatedAt: this.updatedAt.getTime()
		});
		this.deletedAt = undefined;
		this.hasFile = true;
		this.recordHistory(body);
	}

	async purge(): Promise<void> {
		await invoke('purge_document', { id: this.id });
		await removeHistory(this).catch(() => {});
	}

	adoptAsDraft(): void {
		this.hasFile = false;
	}

	private async ensureFile(): Promise<void> {
		if (!this.hasFile) await this.saveContent('');
	}

	/** Delete the document from disk and the index. */
	async delete(body?: string): Promise<boolean> {
		await this.snapshot(body);
		const kept = await invoke<boolean>('delete_document', {
			id: this.id,
			sourceId: this.source.id,
			relPath: this._relPath
		});
		if (kept) this.deletedAt = new Date();
		else removeHistory(this).catch((e) => console.error('history remove failed', e));
		return kept;
	}

	static async trashAt(source: Source, relPath: string): Promise<string | null> {
		const [row] = await select<{ id: string }>(
			`SELECT id FROM documents WHERE source_id = ?1 AND rel_path = ?2 AND deleted_at IS NULL`,
			[source.id, relPath]
		);
		if (!row) {
			await invoke('delete_document', { id: null, sourceId: source.id, relPath });
			return null;
		}
		await (await MarkdownHandle.fromID(row.id)).delete();
		return row.id;
	}

	/**
	 * Move a document file
	 * TODO: has to trigger rescan of path => folder group update
	 *
	 * @param newRelPath Path, relative to source, to move the document to
	 */
	static async syncSource(sourceId: string): Promise<void> {
		const ids = [...this.places].filter(([, p]) => p.sourceId === sourceId).map(([id]) => id);
		if (ids.length === 0) return;
		const rows = await select<{ id: string; rel_path: string; title: string }>(
			`SELECT id, rel_path, title FROM documents WHERE id IN (${ids.map(() => '?').join(', ')})`,
			ids
		);
		for (const row of rows) {
			const p = this.places.get(row.id);
			if (p && (p.relPath !== row.rel_path || p.title !== row.title)) {
				this.places.set(row.id, { ...p, relPath: row.rel_path, title: row.title });
			}
		}
	}

	async moveToPath(newRelPath: string): Promise<void> {
		await this.ensureFile();
		const oldRelPath = this._relPath;
		await invoke('move_document', {
			sourceId: this.source.id,
			relPath: oldRelPath,
			newRelPath
		});
		this.updateLocation(this.source, newRelPath, stemOf(newRelPath));
		await this.updateLinks(oldRelPath);
		await this.stripLeftProjects(this.source.id, oldRelPath);
	}

	/**
	 * Move a document into a different source (and optionally a folder within it)
	 */
	async moveToSource(newSource: Source, newRelPath: string): Promise<void> {
		await this.ensureFile();
		await settleHistory(this.id);
		const oldSourceId = this.source.id;
		await invoke('move_document', {
			sourceId: oldSourceId,
			relPath: this._relPath,
			newRelPath,
			newSourceId: newSource.id
		});
		const oldRelPath = this._relPath;
		this.updateLocation(newSource, newRelPath, stemOf(newRelPath));
		await retargetHistory(this.id, newSource.id);
		await this.stripLeftProjects(oldSourceId, oldRelPath);
	}

	/**
	 * will update this to allow mutation of other fields, for now need to easily update dates
	 */
	async saveMeta(meta: { createdAt?: Date; updatedAt?: Date }): Promise<void> {
		await this.ensureFile();
		const mtime = await invoke<number>('save_document_meta', {
			id: this.id,
			sourceId: this.source.id,
			relPath: this._relPath,
			createdAt: meta.createdAt ? meta.createdAt.toISOString() : null,
			updatedAt: meta.updatedAt ? meta.updatedAt.toISOString() : null
		});
		noteSelfWrite(this.source.id, this._relPath, mtime);
		if (meta.createdAt) this.createdAt = meta.createdAt;
		if (meta.updatedAt) this.updatedAt = meta.updatedAt;
	}

	/**
	 * Rename the document file, which is what the title is derived from
	 *
	 * @param title
	 */
	async rename(title: string): Promise<void> {
		await this.ensureFile();
		const oldRelPath = this._relPath;
		const ext = oldRelPath.match(/\.[^./]+$/)?.[0] ?? '.md';
		const newRel: string = await invoke('rename_document', {
			sourceId: this.source.id,
			relPath: oldRelPath,
			newName: title + ext
		});
		this.updateLocation(this.source, newRel, title);
		await this.updateLinks(oldRelPath);
	}

	// ── Util ─────────────────────────────────────────────────────────────────────────

	get isUnlisted(): boolean {
		return this.unlisted;
	}

	get isDraft(): boolean {
		return !this.hasFile;
	}

	get isNew(): boolean {
		return this.isDraft || MarkdownHandle.unopened.has(this.id);
	}

	markOpened() {
		MarkdownHandle.unopened.delete(this.id);
	}
}

export default MarkdownHandle;
