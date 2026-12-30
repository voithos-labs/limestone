import { invoke } from '@tauri-apps/api/core';
import { appDataDir, join } from '@tauri-apps/api/path';
import { copyFile, exists, mkdir } from '@tauri-apps/plugin-fs';
import { v4 as uuidv4 } from 'uuid';

import { execute, select } from '#lib/services/db.js';
import {
	copyHistory,
	dropUnpushed,
	historyText,
	landHistory,
	lastHistoryText,
	onHistoryAppend,
	releaseHistory,
	unpushedHistory,
	type BodyFile,
	type DocRef,
	type Place
} from '#lib/services/history.js';
import {
	createSource,
	creationSource,
	defaultNoteDir,
	listSources,
	sourceName,
	moveSource,
	removeSource,
	getSource,
	getDefaultSourceId,
	reconcileSource,
	setDefaultSource,
	syncedTo,
	noteSelfWrite,
	onSourceReconciled,
	requestReconcile,
	updateSource,
	type Source,
	type SourceConfig
} from '#lib/models/Source.js';
import MarkdownHandle from '#lib/models/MarkdownHandle.js';
import { tagId, tagSlug } from '#lib/models/Tag.js';
import { folderId, folderIdPath, folderIdSource } from '#lib/models/Folder.js';
import {
	appViewsReplaced,
	leftProjectKeys,
	onAppViewChange,
	onViewFileChange
} from '#lib/models/View.svelte.js';
import { appSettings, onSettingChange } from '#lib/models/Settings.svelte.js';
import { rewriteAppState } from '#lib/models/Session.svelte.js';
import { flushAll } from '#lib/services/platform.js';
import { sanitizeSegment } from '#lib/util/paths.js';
import {
	cloudStatus,
	covers,
	type BlockedFile,
	type FileSync,
	type Person,
	type Role,
	type Share,
	type ShareRoot
} from '#lib/services/cloudStatus.svelte.js';
import { plan } from '#lib/services/plan.svelte.js';
import { settleRepeats } from '#lib/views/repeating.js';
import {
	equal,
	mergeKeys,
	mergeProperties,
	syncSource,
	type Change,
	type FolderRow,
	type FolderSync,
	type Row,
	type SyncResult,
	type SyncState,
	type SyncStore
} from '#lib/services/sync.js';
import { pageStyles, type PageStyle } from '#lib/services/pageStyle.svelte.js';

/* ---------------------------------- Types --------------------------------- */

interface CloudSetting {
	url?: string;
	token?: string;
	email?: string;
	id?: string;
}

interface CloudConfig {
	url: string;
	token: string;
	account: string;
	sources: string[];
}

interface LocalRow {
	id: string;
	title: string;
	rel_path: string;
	properties: string;
	tags: string;
	created_at: number;
	updated_at: number;
	accessed_at: number;
	deleted_at: number | null;
	mtime: number | null;
}

interface At {
	heads: string[];
	mtime: number;
}

type Saved = SyncState & Partial<At> & { refs?: string[] };

const PAGE = '$page.';
const PROPERTY_TRIES = 4;

function pageKeys(id: string): Row['properties'] {
	const page = Object.entries(pageStyles.of(id));
	return Object.fromEntries(page.map(([key, value]) => [PAGE + key, value]));
}

function splitPage(row: Row): { page: PageStyle; properties: Row['properties'] } {
	const page: Record<string, unknown> = {};
	const properties: Row['properties'] = {};
	for (const [key, value] of Object.entries(row.properties)) {
		if (key.startsWith(PAGE)) page[key.slice(PAGE.length)] = value;
		else properties[key] = value;
	}
	return { page, properties };
}

/* --------------------------------- Timing --------------------------------- */

const SYNC_DEBOUNCE_MS = 1000; // fuck w this for live, I think around 100ms is what google docs uses
const SYNC_ALONE_MS = 5000;
const SYNC_LIVE_MS = 50;
const SYNC_DEEP_POLLS = 5;
const SYNC_POLL_MS = 60_000; // backup poll rate
const LIVE_RETRY_MS = 2_000;
const REQUEST_MS = 60_000;
const CLIENT = crypto.randomUUID(); // session id

/* --------------------------------- Errors --------------------------------- */

class Gone extends Error {}

class SignedOut extends Error {}

class Refused extends Error {}

class Ended extends Error {}

class Offline extends Error {}

export class Unconfirmed extends Error {}

class Stale extends Error {
	constructor(readonly epoch: number) {
		super();
	}
}

/* -------------------------------- Requests -------------------------------- */

let heldToken: Promise<string | null> | null = null;

async function keepToken(token: string | null): Promise<boolean> {
	heldToken = Promise.resolve(token);
	const stored = token
		? invoke('set_secret', { name: 'cloud', value: token })
		: invoke('delete_secret', { name: 'cloud' });
	return stored.then(
		() => true,
		(e) => {
			console.error('could not reach the keychain', e);
			return false;
		}
	);
}

async function cloudSetting(): Promise<CloudSetting | null> {
	const cloud = await invoke<CloudSetting | null>('get_setting', { key: 'cloud' });
	if (!cloud) return null;
	const kept: CloudSetting = { url: cloud.url, email: cloud.email, id: cloud.id };
	if (cloud.token && (await keepToken(cloud.token))) {
		await invoke('set_setting_global', { key: 'cloud', value: kept });
	}
	heldToken ??= invoke<string | null>('get_secret', { name: 'cloud' }).catch(() => null);
	return { ...kept, token: (await heldToken) ?? undefined };
}

async function saveCloud(value: CloudSetting): Promise<void> {
	await keepToken(value.token ?? null);
	const kept: CloudSetting = { url: value.url, email: value.email, id: value.id };
	await invoke('set_setting_global', { key: 'cloud', value: kept });
}

async function cloudConfig(): Promise<CloudConfig | null> {
	const cloud = await cloudSetting();
	if (!cloud?.url || !cloud.token) return null;
	const sources = await invoke<Source[]>('get_sources');
	return {
		url: cloud.url,
		token: cloud.token,
		account: `${cloud.url} ${cloud.id ?? cloud.email ?? ''}`,
		sources: sources.filter((s) => syncedTo(s, cloud.id)).map((s) => s.id)
	};
}

async function call(cloud: CloudConfig, path: string, init?: RequestInit): Promise<Response> {
	const res = await fetch(cloud.url + path, {
		...init,
		cache: 'no-store',
		signal: AbortSignal.timeout(REQUEST_MS),
		headers: { ...init?.headers, authorization: `Bearer ${cloud.token}`, 'x-client': CLIENT }
	}).catch(() => {
		throw new Offline();
	});
	if (res.status === 401) throw new SignedOut();
	if (res.status === 410) throw new Gone();
	if (res.status === 403) {
		const body = await res
			.clone()
			.json()
			.catch(() => null);
		if (body?.error === 'unconfirmed') throw new Unconfirmed();
	}
	return res;
}

function send(cloud: CloudConfig, method: string, path: string, body: unknown): Promise<Response> {
	return call(cloud, path, {
		method,
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
}

/* --------------------------------- Helpers -------------------------------- */

function iso(ms: number | null): string | null {
	return ms ? new Date(ms).toISOString() : null;
}

function ms(date: string | null): number | null {
	return date === null ? null : new Date(date).getTime();
}

function sameSet(a: string[], b: string[]): boolean {
	return a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
}

/* ------------------------------ Source store ------------------------------ */

type Roles = Record<string, Role>;

interface ListingPart {
	documents: { id: string }[];
	folders: { id: string }[];
	version: number;
	since: number | null;
	roles?: Roles;
}

interface Listing {
	version: number;
	documents: Map<string, { id: string; seq?: number }>;
	folders: Map<string, { id: string }>;
	roles?: Roles;
}

interface Cursor {
	id: string;
	before: number;
	after: number;
}

interface Delivered {
	before: number;
	after: number;
	changes: { doc_id: string; seq: number; hash: string; bytes: string }[];
}

class SourceStore implements SyncStore {
	private states: Map<string, Saved> | null = null;
	private local = new Map<string, LocalRow>();
	private at = new Map<string, At>();
	private looked = new Set<string>();
	grown = new Set<string>();
	private pendingTags = new Map<string, string[]>();
	private projectDirs = new Map<string, string>();
	private projectState = new Map<string, unknown>();
	private purged = new Map<string, SyncState>();
	announced = false;
	epoch: number | null = null;
	assets = new Set<string>();
	assetsStale = true;
	assetsLook = false;
	reshaped = false;
	files: FileSync = 'ok';
	hold: { why: 'full' | 'paused'; until: number } | null = null;
	covers = new Set<string>();
	blocked = new Map<string, { hash: string; by: string | null }>();
	private source: Promise<Source> | null = null;
	listing: Listing | null = null;
	delivered = new Map<string, Delivered>();
	stale = true;
	private fresh = new Map<string, Row>();
	private theirs = new Map<string, Set<string>>();

	constructor(readonly sourceId: string) {}

	private ref(id: string) {
		return { id, source: { id: this.sourceId } };
	}

	private async rows(only: string | null = null): Promise<LocalRow[]> {
		return select<LocalRow>(
			`SELECT d.id, d.title, d.rel_path, d.properties, d.created_at, d.updated_at,
                    d.accessed_at, d.deleted_at, d.mtime,
                    (SELECT json_group_array(t.slug)
                     FROM document_tags dt JOIN tags t ON t.id = dt.tag_id
                     WHERE dt.document_id = d.id) AS tags
             FROM documents d
             WHERE d.source_id = ?1 AND d.document_type = 'md'
               AND (d.mtime IS NOT NULL OR d.deleted_at IS NOT NULL)
               AND (?2 IS NULL OR d.id = ?2)`,
			[this.sourceId, only]
		);
	}

	private toRow(r: LocalRow): Row {
		return {
			id: r.id,
			source_id: this.sourceId,
			document_type: 'md',
			title: r.title,
			rel_path: r.rel_path,
			tags: (JSON.parse(r.tags) as string[]).sort(),
			properties: { ...JSON.parse(r.properties), ...pageKeys(r.id) },
			created_at: iso(r.created_at),
			updated_at: iso(r.updated_at),
			accessed_at: iso(r.accessed_at),
			deleted_at: iso(r.deleted_at),
			purged_at: null
		};
	}

	private async arrived(id: string, mine: string, merged: string): Promise<void> {
		if (mine === merged || !merged.includes('![')) return;
		const [had, has] = await invoke<string[][]>('body_files', {
			sourceId: this.sourceId,
			bodies: [mine, merged]
		});
		const own = new Set(had.map((p) => p.toLowerCase()));
		const known = this.theirs.get(id) ?? new Set<string>();
		const added = has.map((p) => p.toLowerCase()).filter((p) => !own.has(p) && !known.has(p));
		if (!added.length) return;
		const row = this.local.get(id);
		const made = this.fresh.get(id);
		const relPath = row?.rel_path ?? made!.rel_path;
		const createdAt = row?.created_at ?? ms(made!.created_at) ?? Date.now();
		await this.markTheirs(id, relPath, createdAt, [...known, ...added]);
	}

	async markTheirs(
		id: string,
		relPath: string,
		createdAt: number,
		theirs: string[]
	): Promise<void> {
		this.theirs.set(id, new Set(theirs));
		await invoke('sync_theirs_save', {
			sourceId: this.sourceId,
			docId: id,
			relPath,
			createdAt,
			theirs
		});
	}

	async unreported(): Promise<{ doc_id: string; rel_paths: string[] }[]> {
		const rows = await select<{ id: string; rel_path: string }>(
			`SELECT d.id, a.rel_path FROM asset_refs a JOIN documents d ON d.id = a.document_id
             WHERE d.source_id = ?1 AND d.document_type = 'md' AND d.deleted_at IS NULL`,
			[this.sourceId]
		);
		const found = new Map<string, string[]>();
		for (const { id, rel_path } of rows) {
			const saved = this.states?.get(id);
			if (!saved?.base || saved.refs?.includes(rel_path) || !sendable(rel_path)) continue;
			if (this.theirs.get(id)?.has(rel_path.toLowerCase())) continue;
			found.set(id, [...(found.get(id) ?? []), rel_path]);
		}
		return [...found].map(([doc_id, rel_paths]) => ({ doc_id, rel_paths }));
	}

	landed(id: string): boolean {
		return !!this.states?.get(id)?.base;
	}

	async reported(id: string, relPaths: string[]): Promise<void> {
		const was = this.states!.get(id);
		if (was) await this.persist(id, { ...was, refs: [...(was.refs ?? []), ...relPaths] });
	}

	private file(id: string): BodyFile {
		let whole = false;
		return {
			arrived: (mine, merged) => this.arrived(id, mine, merged),
			read: async () => {
				const r = this.local.get(id);
				if (!r || r.deleted_at) return null;
				try {
					const raw = await invoke<string>('read_document', {
						sourceId: this.sourceId,
						relPath: r.rel_path
					});
					const { body, error } = MarkdownHandle.deserialize(raw);
					whole = !!error;
					return body;
				} catch {
					return null;
				}
			},
			write: async (text) => {
				const r = this.local.get(id)!;
				const mtime = await invoke<number>('write_document', {
					sourceId: this.sourceId,
					relPath: r.rel_path,
					body: text,
					patch: null,
					rebuild: whole,
					updatedAt: Date.now(),
					create: false
				});
				noteSelfWrite(this.sourceId, r.rel_path, mtime);
				r.mtime = mtime;
			}
		};
	}

	private async persist(id: string, saved: Saved): Promise<void> {
		await invoke('sync_save', { sourceId: this.sourceId, docId: id, sync: saved });
		this.states!.set(id, saved);
	}

	async docs(): Promise<{ row: Row; sync: SyncState | null }[]> {
		if (!this.states) {
			const held = await invoke<
				Record<string, { sync: Saved | null; theirs: string[]; page: PageStyle | null }>
			>('sync_load', { sourceId: this.sourceId });
			this.states = new Map();
			for (const [id, { sync, theirs, page }] of Object.entries(held)) {
				if (page) pageStyles.hold(id, page);
				if (sync) this.states.set(id, sync);
				if (theirs.length) this.theirs.set(id, new Set(theirs));
			}
		}
		const states = this.states;
		const rows = await this.rows();
		this.source = null;
		this.fresh.clear();
		this.local = new Map(rows.map((r) => [r.id, r]));
		this.looked.clear();
		const out: { row: Row; sync: SyncState | null }[] = rows
			.filter((r) => !r.deleted_at || states.has(r.id))
			.map((r) => {
				const saved = states.get(r.id);
				const sync = saved
					? { rev: saved.rev, cursor: saved.cursor, pushed: saved.pushed, base: saved.base }
					: null;
				return { row: this.toRow(r), sync };
			});
		this.purged.clear();
		const purged = await invoke<Record<string, SyncState>>('sync_purged_load', {
			sourceId: this.sourceId
		});
		for (const [id, sync] of Object.entries(purged)) {
			if (this.local.has(id)) continue;
			if (!sync.base || sync.base.purged_at) {
				await invoke('sync_purged_set', { sourceId: this.sourceId, docId: id, sync: null });
				continue;
			}
			const at = new Date().toISOString();
			this.purged.set(id, sync);
			states.delete(id);
			out.push({
				row: { ...sync.base, deleted_at: sync.base.deleted_at ?? at, purged_at: at },
				sync: { rev: sync.rev, cursor: sync.cursor, pushed: sync.pushed, base: sync.base }
			});
		}
		return out;
	}

	private async land(id: string, remote: string[], file = this.file(id)): Promise<string[]> {
		const at = this.at.get(id)?.heads ?? this.states!.get(id)?.heads ?? null;
		const { heads, inStep } = await landHistory(this.ref(id), at, remote, file);
		const r = this.local.get(id);
		if (inStep && r) this.at.set(id, { heads, mtime: r.mtime ?? 0 });
		this.looked.add(id);
		return heads;
	}

	async unpushed(id: string, pushed: string[]): Promise<{ heads: string[]; changes: Change[] }> {
		const r = this.local.get(id);
		if (!r) return { heads: pushed, changes: [] };
		const grown = this.grown.delete(id);
		const at = this.at.get(id) ?? this.states!.get(id);
		const still = !grown && !!at?.heads && at.mtime === (r.mtime ?? 0);
		if (still && at.heads!.join() === pushed.join()) return { heads: pushed, changes: [] };
		if (grown || !this.looked.has(id)) await this.land(id, []);
		const out = await unpushedHistory(this.ref(id), pushed);
		await releaseHistory(id);
		return out;
	}

	private async materialize(id: string): Promise<void> {
		const row = this.fresh.get(id);
		if (!row) return;
		this.reshaped = true;
		const text = await historyText(this.ref(id));
		const source = await (this.source ??= getSource(this.sourceId));
		const { page, properties } = splitPage(row);
		const create = () =>
			MarkdownHandle.create(source, row.title, row.rel_path, [], properties, row.id);
		const doc = await create().catch(async () => {
			await execute(`DELETE FROM documents WHERE id = ?1 AND mtime IS NULL`, [id]);
			return create();
		});
		const createdAt = ms(row.created_at);
		if (createdAt !== null) {
			await execute(`UPDATE documents SET created_at = ?2 WHERE id = ?1`, [id, createdAt]);
		}
		await doc.saveContent(text).catch((e) => {
			requestReconcile(this.sourceId);
			throw e;
		});
		if (!equal(page, pageStyles.of(id))) await pageStyles.save(doc, doc.relPath, page);
		const [made] = await this.rows(id);
		if (made) this.local.set(id, made);
		this.fresh.delete(id);
		this.pendingTags.set(id, row.tags);
	}

	async applyChanges(id: string, changes: string[]): Promise<string[]> {
		if (this.fresh.has(id)) {
			const heads = await this.land(id, changes, {
				...this.file(id),
				read: async () => null,
				write: async () => {}
			});
			await this.materialize(id);
			const made = this.local.get(id);
			if (made) this.at.set(id, { heads, mtime: made.mtime ?? 0 });
			return heads;
		}
		if (!this.local.has(id)) return [];
		return this.land(id, changes);
	}

	async saveSync(id: string, sync: SyncState): Promise<void> {
		await this.materialize(id);
		const r = this.local.get(id);
		if (!r) {
			const done = !!sync.base?.purged_at;
			if (!done && !this.purged.has(id)) return;
			await invoke('sync_purged_set', {
				sourceId: this.sourceId,
				docId: id,
				sync: done ? null : sync
			});
			return;
		}
		await this.applyTags(id);
		const at = this.at.get(id) ?? this.states!.get(id);
		this.at.delete(id);
		await this.persist(id, {
			rev: sync.rev,
			cursor: sync.cursor,
			pushed: sync.pushed,
			base: sync.base,
			heads: at?.heads,
			mtime: at?.mtime,
			refs: this.states!.get(id)?.refs
		});
		await releaseHistory(id);
	}

	unsynced(): boolean {
		if (!this.states) return true;
		for (const r of this.local.values()) {
			if (r.deleted_at) continue;
			const s = this.states.get(r.id);
			if (!s?.heads || s.heads.join() !== s.pushed.join() || s.mtime !== (r.mtime ?? 0))
				return true;
		}
		return false;
	}

	async settle(): Promise<void> {
		for (const [id, at] of this.at) {
			const was = this.states!.get(id);
			if (was) await this.persist(id, { ...was, ...at });
		}
		this.at.clear();
	}

	private async applyTags(id: string): Promise<void> {
		const want = this.pendingTags.get(id);
		this.pendingTags.delete(id);
		const r = this.local.get(id);
		if (!want || !r || r.deleted_at) return;
		const have = await invoke<{ metadata: string[]; body: string[] }>('read_document_tags', {
			sourceId: this.sourceId,
			relPath: r.rel_path,
			id
		});
		const inBody = new Set(have.body.map(tagSlug));
		const known = JSON.parse(r.tags) as string[];
		const added = have.metadata.map(tagSlug).filter((t) => !known.includes(t));
		const tags = [...new Set([...want, ...added])].filter((t) => !inBody.has(t));
		r.tags = JSON.stringify([...new Set([...want, ...added])]);
		if (sameSet(tags, have.metadata.map(tagSlug))) return;
		const mtime = await invoke<number>('set_document_tags', {
			id,
			sourceId: this.sourceId,
			relPath: r.rel_path,
			tags
		});
		noteSelfWrite(this.sourceId, r.rel_path, mtime);
	}

	async applyRow(row: Row): Promise<Row | void> {
		const cur = this.local.get(row.id);
		const createdAt = ms(row.created_at);
		if (row.purged_at) {
			this.fresh.delete(row.id);
			if (!cur) return;
			this.reshaped = true;
			const kept = cur.deleted_at || (await (await MarkdownHandle.fromID(row.id)).delete());
			if (kept) await invoke('purge_document', { id: row.id });
			this.local.delete(row.id);
			this.states?.delete(row.id);
			return;
		}
		if (!cur) {
			if (row.deleted_at) this.fresh.delete(row.id);
			else this.fresh.set(row.id, row);
			return;
		}

		if (row.deleted_at && !cur.deleted_at) {
			this.reshaped = true;
			const kept = await (await MarkdownHandle.fromID(row.id)).delete();
			if (kept) cur.deleted_at = Date.now();
			else this.local.delete(row.id);
			if (!kept) return;
		}
		if (row.deleted_at) {
			const deletedAt = ms(row.deleted_at);
			if (deletedAt !== cur.deleted_at) {
				await execute(`UPDATE documents SET deleted_at = ?2 WHERE id = ?1`, [row.id, deletedAt]);
				cur.deleted_at = deletedAt;
			}
			if (row.rel_path !== cur.rel_path) {
				await execute(`UPDATE documents SET rel_path = ?2, title = ?3 WHERE id = ?1`, [
					row.id,
					row.rel_path,
					row.title
				]);
				cur.rel_path = row.rel_path;
			}
			return;
		}
		if (cur.deleted_at) {
			this.reshaped = true;
			const doc = await MarkdownHandle.fromID(row.id);
			await doc.restore((await lastHistoryText(this.ref(row.id))) ?? '', false);
			cur.deleted_at = null;
			cur.rel_path = doc.relPath;
		}
		if (row.rel_path !== cur.rel_path) {
			this.reshaped = true;
			await invoke('move_document', {
				sourceId: this.sourceId,
				relPath: cur.rel_path,
				newRelPath: row.rel_path
			});
			await this.prune(cur.rel_path.split('/').slice(0, -1).join('/'));
			cur.rel_path = row.rel_path;
			cur.title = row.title;
			await MarkdownHandle.syncSource(this.sourceId);
		}
		if (createdAt !== null && createdAt !== cur.created_at) {
			const mtime = await invoke<number>('save_document_meta', {
				id: row.id,
				sourceId: this.sourceId,
				relPath: cur.rel_path,
				createdAt: row.created_at,
				updatedAt: null
			});
			noteSelfWrite(this.sourceId, cur.rel_path, mtime);
			cur.created_at = createdAt;
		}
		const { page, properties } = splitPage(row);
		let landed = properties;
		if (!equal(page, pageStyles.of(row.id))) {
			await pageStyles.save(this.ref(row.id), cur.rel_path, page);
		}
		if (!equal(properties, JSON.parse(cur.properties))) {
			landed = await this.writeProperties(cur, properties);
		}
		const updatedAt = ms(row.updated_at);
		if (updatedAt !== null && updatedAt > cur.updated_at) {
			await execute(`UPDATE documents SET updated_at = ?2 WHERE id = ?1`, [row.id, updatedAt]);
			cur.updated_at = updatedAt;
		}
		this.pendingTags.set(row.id, row.tags);
		if (landed !== properties) return { ...row, properties: { ...landed, ...pageKeys(row.id) } };
	}

	private async writeProperties(
		cur: LocalRow,
		properties: Row['properties']
	): Promise<Row['properties']> {
		const base: Row['properties'] = JSON.parse(cur.properties);
		let expected = base;
		let next = properties;
		for (let tries = 0; tries < PROPERTY_TRIES; tries++) {
			const { mtime, current } = await invoke<{
				mtime: number;
				current: Row['properties'] | null;
			}>('set_document_properties', {
				id: cur.id,
				sourceId: this.sourceId,
				relPath: cur.rel_path,
				properties: next,
				expected
			});
			if (!current) {
				noteSelfWrite(this.sourceId, cur.rel_path, mtime);
				cur.properties = JSON.stringify(next);
				return next;
			}
			expected = current;
			next = mergeProperties(current, base, properties);
		}
		throw new Error('this note kept changing while it synced');
	}

	async leave(id: string): Promise<void> {
		const r = this.local.get(id);
		if (r) {
			const now = new Date().toISOString();
			await this.applyRow({ ...this.toRow(r), deleted_at: now, purged_at: now });
		}
		this.fresh.delete(id);
		this.purged.delete(id);
		await invoke('sync_purged_set', { sourceId: this.sourceId, docId: id, sync: null });
	}

	async restore(id: string): Promise<void> {
		const saved = this.states?.get(id);
		if (!saved || !this.local.has(id)) throw new Error('this note has not synced yet');
		await dropUnpushed(this.ref(id), saved.pushed, this.file(id));
		this.at.delete(id);
		await releaseHistory(id);
	}

	async forgetDeletions(): Promise<void> {
		for (const { row } of await this.docs()) if (row.deleted_at) await this.leave(row.id);
		const state: Record<string, FolderSync> = {};
		for (const { row, sync } of await this.folders())
			if (sync && !row.deleted_at) state[row.id] = sync;
		await this.saveFolders(state);
	}

	private async prune(relDir: string): Promise<void> {
		if (!relDir) return;
		const source = await getSource(this.sourceId);
		await invoke('remove_empty_dirs', { path: source.path, rel: relDir });
	}

	async folders(): Promise<{ row: FolderRow; sync: FolderSync | null }[]> {
		const state =
			(await invoke<Record<string, FolderSync> | null>('sync_folders_load', {
				sourceId: this.sourceId
			})) ?? {};
		const marked = await select<{ id: string }>(
			`SELECT id FROM folders WHERE view = 1 AND id LIKE ?1`,
			[`${folderId(this.sourceId, '')}%`]
		);
		this.projectDirs.clear();
		this.covers.clear();
		const out: { row: FolderRow; sync: FolderSync | null }[] = [];
		for (const { id: unit } of marked) {
			const relDir = folderIdPath(unit);
			const text = await invoke<string | null>('view_file_read', {
				sourceId: this.sourceId,
				relDir
			}).catch(() => null);
			let json: Record<string, unknown> | null = null;
			try {
				json = text ? JSON.parse(text) : null;
			} catch {
				json = null;
			}
			if (!json || typeof json.id !== 'string' || this.projectDirs.has(json.id)) continue;
			const { id, unit: _unit, state: mine, ...config } = json;
			this.projectDirs.set(id, relDir);
			this.projectState.set(id, mine);
			const cover = typeof config.cover === 'string' ? config.cover.split('?')[0] : '';
			if (cover && !/^[a-z][a-z0-9+.-]*:/i.test(cover)) this.covers.add(cover);
			out.push({
				row: { id, source_id: this.sourceId, rel_dir: relDir, config, deleted_at: null },
				sync: state[id] ?? null
			});
		}
		for (const [id, sync] of Object.entries(state)) {
			if (this.projectDirs.has(id) || !sync.base) continue;
			const deleted_at = sync.base.deleted_at ?? new Date().toISOString();
			out.push({ row: { ...sync.base, deleted_at }, sync });
		}
		return out;
	}

	async applyFolder(row: FolderRow): Promise<void> {
		this.reshaped = true;
		const was = this.projectDirs.get(row.id);
		if (was !== undefined && (row.deleted_at || was !== row.rel_dir)) {
			await invoke('view_file_remove', { sourceId: this.sourceId, relDir: was });
			this.projectDirs.delete(row.id);
			if (!row.deleted_at) await this.prune(was);
		}
		if (row.deleted_at) return;
		for (const [id, dir] of this.projectDirs) if (dir === row.rel_dir) this.projectDirs.delete(id);
		const source = await getSource(this.sourceId);
		if (row.rel_dir) await invoke('make_dir', { path: source.path, rel: row.rel_dir });
		const unit = folderId(this.sourceId, row.rel_dir);
		await invoke('view_file_write', {
			sourceId: this.sourceId,
			relDir: row.rel_dir,
			text: JSON.stringify(
				{ id: row.id, unit, ...row.config, state: this.projectState.get(row.id) ?? {} },
				null,
				2
			)
		});
		this.projectDirs.set(row.id, row.rel_dir);
	}

	async saveFolders(state: Record<string, FolderSync>): Promise<void> {
		await invoke('sync_folders_save', { sourceId: this.sourceId, state });
	}
}

/* ------------------------------- Sync round ------------------------------- */

const stores = new Map<string, SourceStore>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const running = new Map<string, Promise<SyncResult | null>>();
const again = new Set<string>();
const moving = new Map<string, Promise<void>>();
const revive = new Set<string>();

async function round(sourceId: string): Promise<SyncResult | null> {
	const cloud = await cloudConfig();
	if (!cloud || !cloud.sources.includes(sourceId)) {
		cloudStatus.clear(sourceId);
		return null;
	}
	cloudStatus.begin(sourceId);
	const store = stores.get(sourceId) ?? new SourceStore(sourceId);
	stores.set(sourceId, store);
	const guest = !!cloudStatus.guest(sourceId);
	if (!store.announced && !guest) {
		const source = await getSource(sourceId);
		const res = await send(cloud, 'PUT', `/sources/${sourceId}`, {
			title: source.title,
			config: { note_location: source.note_location, asset_location: source.asset_location },
			revive: revive.delete(sourceId)
		});
		if (res.status === 403) throw new Refused();
		if (!res.ok) throw new Error(`source upsert failed with ${res.status}`);
		store.announced = true;
	}
	const result = await syncSource(cloud.url, sourceId, store, async (url, init) => {
		const path = String(url).slice(cloud.url.length);
		const rows = path.endsWith('/documents');
		const held = rows ? store.listing : null;
		if (held && heard && !store.stale) {
			return Response.json({
				documents: [...held.documents.values()],
				folders: [...held.folders.values()],
				roles: held.roles
			});
		}
		if (rows) store.stale = false;
		if (path === '/changes') {
			const { since } = JSON.parse(String(init?.body)) as { since: Record<string, number> };
			const parts = Object.entries(since).map(([id, cursor]) => {
				const got = store.delivered.get(id);
				store.delivered.delete(id);
				return got?.before === cursor ? got.changes : null;
			});
			if (parts.every((part) => part !== null))
				return Response.json({ changes: parts.flat(), more: false });
		}
		const res = await call(cloud, held ? `${path}?since=${held.version}` : path, init).catch(
			(e) => {
				if (rows) store.stale = true;
				throw e;
			}
		);
		if (rows && !res.ok) store.stale = true;
		if (guest && (res.status === 403 || (rows && res.status === 404))) throw new Ended();
		if (res.status === 403) throw new Refused();
		const epoch = res.headers.get('x-epoch');
		store.epoch ??= await invoke<number>('sync_epoch', { sourceId });
		if (epoch !== null && Number(epoch) !== store.epoch) {
			store.listing = null;
			throw new Stale(Number(epoch));
		}
		if (guest && path === '/push' && res.ok) {
			const { documents }: { documents: { id: string }[] } = await res.clone().json();
			if (documents.some(({ id }) => !store.listing?.roles?.[id])) store.stale = true;
		}
		if (!rows || !res.ok) return res;
		const part: ListingPart = await res.json();
		const reshared =
			part.since === null ||
			part.folders.length > 0 ||
			!part.documents.length ||
			!equal(part.roles, held?.roles);
		if (held && part.version !== held.version && reshared && cloudStatus.shares.has(sourceId))
			requestAccount(false, true);
		const whole: Listing = (part.since === null ? null : held) ?? {
			version: 0,
			documents: new Map(),
			folders: new Map()
		};
		for (const row of part.documents) whole.documents.set(row.id, row);
		for (const row of part.folders) whole.folders.set(row.id, row);
		whole.version = part.version;
		if (part.roles) {
			whole.roles = part.roles;
			for (const id of whole.documents.keys()) if (!(id in part.roles)) whole.documents.delete(id);
		}
		store.listing = whole;
		return Response.json({
			documents: [...whole.documents.values()],
			folders: [...whole.folders.values()],
			roles: whole.roles
		});
	});
	await store.settle();
	if (store.reshaped || result.pulledRows > 0 || result.pulledChanges > 0)
		requestReconcile(sourceId, store.reshaped);
	store.reshaped = false;
	if (result.stuck.length) console.error('notes that could not sync', result.stuck);
	const files = await syncFiles(cloud, sourceId, store).catch((e): FileSync => {
		if (e instanceof SignedOut || e instanceof Gone || e instanceof Unconfirmed) throw e;
		if (!(e instanceof Offline)) console.error('asset sync failed', e);
		return 'failed';
	});
	cloudStatus.done(
		sourceId,
		result.stuck.map(({ id, why }) => ({ id, why })),
		files,
		await blockedFiles(sourceId, store)
	);
	return result;
}

/* ---------------------------------- Files --------------------------------- */

interface AssetStat {
	hash: string;
	size: number;
}

interface RemoteAsset extends AssetStat {
	rel_path: string;
	released: boolean;
	loose: boolean;
	older: string[];
	uploaded_by: string | null;
}

interface AssetEntry {
	hash: string;
	mtime?: number;
	size?: number;
}

const FILE_RANK: FileSync[] = ['ok', 'failed', 'paused', 'large', 'full'];
const MAX_ASSET_BYTES = 100 * 1024 * 1024;
const ASSET_HOLD_MS = 15 * 60_000;

const REFS_PER_PUSH = 200;

const FILE_KINDS: Record<string, string[]> = {
	image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif'],
	svg: ['svg'],
	pdf: ['pdf'],
	media: 'mp3 wav ogg opus m4a aac flac mp4 m4v mov webm mkv'.split(' ')
};

function expectedKind(relPath: string): string | null {
	if (/[:\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069]|[. ]([\\/]|$)/u.test(relPath)) return null;
	const ext = /[^\\/]\.([^.\\/]+)$/.exec(relPath)?.[1].toLowerCase() ?? '';
	return Object.keys(FILE_KINDS).find((kind) => FILE_KINDS[kind].includes(ext)) ?? null;
}

async function blockedFiles(sourceId: string, store: SourceStore): Promise<BlockedFile[]> {
	if (!store.blocked.size) return [];
	const uses = await select<{ id: string; rel_path: string }>(
		`SELECT d.id, a.rel_path FROM asset_refs a JOIN documents d ON d.id = a.document_id
         WHERE d.source_id = ?1 AND d.deleted_at IS NULL`,
		[sourceId]
	);
	return [...store.blocked].map(([path, { by }]) => ({
		path,
		by,
		notes: uses.filter((u) => u.rel_path === path).map((u) => u.id)
	}));
}

function sendable(relPath: string): boolean {
	if (relPath.length > 1024 || relPath.includes('\0') || /^([\\/]|[A-Za-z]:)/.test(relPath))
		return false;
	return !relPath.split(/[\\/]/).includes('..');
}

async function syncFiles(
	cloud: CloudConfig,
	sourceId: string,
	store: SourceStore
): Promise<FileSync> {
	const refs = await store.unreported();
	for (let i = 0; i < refs.length; i += REFS_PER_PUSH) {
		const part = refs.slice(i, i + REFS_PER_PUSH);
		const res = await send(cloud, 'POST', '/push', { refs: part });
		if (!res.ok) throw new Error(`reporting files failed with ${res.status}`);
		for (const { doc_id, rel_paths } of part) await store.reported(doc_id, rel_paths);
	}
	return syncAssets(cloud, sourceId, store);
}

function reloadImages(): void {
	for (const img of document.images) {
		if (img.src && img.complete && !img.naturalWidth) img.src = img.src;
	}
}

async function syncAssets(
	cloud: CloudConfig,
	sourceId: string,
	store: SourceStore
): Promise<FileSync> {
	let outcome: FileSync = 'ok';
	const worse = (next: FileSync) => {
		if (FILE_RANK.indexOf(next) > FILE_RANK.indexOf(outcome)) outcome = next;
	};
	const refused = (status: number) => {
		const why = status === 507 ? 'full' : status === 429 ? 'paused' : 'failed';
		if (why !== 'failed') store.hold = { why, until: Date.now() + ASSET_HOLD_MS };
		worse(why);
	};
	const paths = async (query: string) =>
		new Set((await select<{ rel_path: string }>(query, [sourceId])).map((r) => r.rel_path));
	const linked = await paths(
		`SELECT a.rel_path FROM asset_refs a JOIN documents d ON d.id = a.document_id
         WHERE d.source_id = ?1 AND d.deleted_at IS NULL`
	);
	const wanted = await paths(
		`SELECT rel_path FROM documents
         WHERE source_id = ?1 AND document_type != 'md' AND deleted_at IS NULL AND mtime IS NOT NULL`
	);
	for (const relPath of store.covers) linked.add(relPath);
	for (const relPath of linked) wanted.add(relPath);
	const pending = [...wanted].filter((p) => !store.assets.has(p));
	const dropped = [...store.assets].filter((p) => !wanted.has(p));
	const look = store.assetsLook;
	store.assetsLook = false;
	if (!pending.length && !dropped.length && !store.assetsStale && !look) return store.files;

	const saved = await invoke<Record<string, string | AssetEntry>>('sync_assets', { sourceId });
	const synced: Record<string, AssetEntry> = Object.fromEntries(
		Object.entries(saved).map(([p, e]) => [p, typeof e === 'string' ? { hash: e } : e])
	);
	const stat = (relPath: string) => invoke<AssetStat | null>('asset_stat', { sourceId, relPath });
	const timesOf = (relPaths: string[]) =>
		invoke<Record<string, [number, number]>>('asset_times', { sourceId, relPaths });
	const times = await timesOf([...wanted]);
	const fresh = (p: string) =>
		!!times[p] && synced[p]?.mtime === times[p][0] && synced[p].size === times[p][1];
	const hold = store.hold && store.hold.until > Date.now() ? store.hold.why : null;
	const moved =
		!hold && [...wanted].some((p) => !!times[p] && !fresh(p) && times[p][1] <= MAX_ASSET_BYTES);
	if (!pending.length && !dropped.length && !store.assetsStale && !moved) return store.files;

	const post = (path: string, body: unknown) => send(cloud, 'POST', path, body);
	const listing = await call(cloud, `/sources/${sourceId}/assets`);
	if (!listing.ok) throw new Error(`asset listing failed with ${listing.status}`);
	const remote = new Map<string, RemoteAsset>(
		((await listing.json()).assets as RemoteAsset[]).map((a) => [a.rel_path, a])
	);
	const me = (await cloudSetting())?.id;
	for (const [p, { hash }] of store.blocked) {
		const now = remote.get(p);
		if (now?.hash !== hash || !(wanted.has(p) || now.loose)) store.blocked.delete(p);
	}
	const settled = (p: string) => fresh(p) && remote.get(p)?.hash === synced[p].hash;
	const uploads = (p: string) =>
		!!times[p] && !fresh(p) && (!remote.has(p) || remote.get(p)!.hash === synced[p]?.hash);

	const release: string[] = [];
	const incoming: string[] = [];
	for (const a of remote.values()) {
		if (a.released || wanted.has(a.rel_path)) continue;
		if (!a.loose) release.push(a.rel_path);
		else if (!synced[a.rel_path]?.hash) incoming.push(a.rel_path);
		else if (!(await stat(a.rel_path))) release.push(a.rel_path);
	}
	const keep = [...remote.values()]
		.filter((a) => a.released && linked.has(a.rel_path))
		.map((a) => a.rel_path);
	for (const [rel_paths, released] of [[release, true] as const, [keep, false] as const]) {
		if (!rel_paths.length || cloudStatus.guest(sourceId)) continue;
		const res = await post('/assets/release', { source_id: sourceId, rel_paths, released });
		if (!res.ok) throw new Error(`asset release failed with ${res.status}`);
	}
	for (const relPath of dropped) store.assets.delete(relPath);

	const behind = [...wanted].filter(
		(p) => store.assets.has(p) && !settled(p) && (remote.has(p) || !!times[p])
	);
	store.assetsStale = false;
	const done = new Map<string, string>();
	for (const relPath of [...pending, ...behind, ...incoming]) {
		const listed = wanted.has(relPath);
		if (listed && settled(relPath)) {
			store.assets.add(relPath);
			continue;
		}
		const large = uploads(relPath) && times[relPath][1] > MAX_ASSET_BYTES;
		const held = hold === 'paused' || (hold === 'full' && uploads(relPath));
		if (large || held) {
			worse(large ? 'large' : hold!);
			if (listed) store.assets.add(relPath);
			continue;
		}
		try {
			const hash = await syncAsset(relPath, remote.get(relPath));
			if (hash === null) continue;
			if (listed) store.assets.add(relPath);
			if (hash) done.set(relPath, hash);
		} catch (e) {
			worse('failed');
			if (!(e instanceof Offline)) console.error('asset sync failed', relPath, e);
		}
	}
	const now = done.size ? await timesOf([...done.keys()]) : {};
	let recorded = false;
	for (const [relPath, hash] of done) {
		const [mtime, size] = now[relPath] ?? [];
		const was = synced[relPath];
		if (was?.hash === hash && was.mtime === mtime && was.size === size) continue;
		synced[relPath] = { hash, mtime, size };
		recorded = true;
	}
	if (recorded) await invoke('sync_assets_save', { sourceId, state: synced });
	return (store.files = outcome);

	async function syncAsset(
		relPath: string,
		theirs: RemoteAsset | undefined
	): Promise<string | null> {
		const known = fresh(relPath) && synced[relPath].hash;
		const mine = known ? { hash: known, size: times[relPath][1] } : await stat(relPath);
		if (!mine && !theirs) return null;
		if (!mine && theirs!.released && !linked.has(relPath)) return '';
		if (mine && theirs && mine.hash === theirs.hash) return mine.hash;
		const last = synced[relPath]?.hash;
		const foreign = !!theirs && theirs.uploaded_by !== me;
		const kind = foreign ? expectedKind(relPath) : null;
		const block = () => {
			store.blocked.set(relPath, { hash: theirs!.hash, by: theirs!.uploaded_by });
			return '';
		};
		if (foreign && !kind) block();
		const kept = store.blocked.has(relPath) && !!mine && !theirs!.older.includes(mine.hash);
		if (mine && (!theirs || (mine.hash !== last && (theirs.hash === last || kept)))) {
			const sent = await upload(relPath, mine);
			if (sent) store.blocked.delete(relPath);
			return sent;
		}
		if (store.blocked.has(relPath)) return '';

		const hash = theirs!.hash;
		const from = mine
			? undefined
			: Object.keys(synced).find(
					(p) => synced[p].hash === hash && (!wanted.has(p) || remote.get(p)?.released)
				);
		if (from && (await stat(from))?.hash === hash) {
			if (await invoke<boolean>('asset_move', { sourceId, from, to: relPath })) {
				delete synced[from];
				requestReconcile(sourceId);
				return hash;
			}
		}

		let replaces = mine?.hash ?? null;
		let aside: string | null = null;
		if (mine && mine.hash !== last && !theirs!.older.includes(mine.hash)) {
			aside = await invoke<string>('asset_set_aside', { sourceId, relPath });
			replaces = null;
		}
		const res = await post('/assets/url', { source_id: sourceId, hash: theirs!.hash });
		if (!res.ok) {
			refused(res.status);
			return null;
		}
		const { url } = await res.json();
		let done = false;
		try {
			done = await invoke<boolean>('asset_download', {
				sourceId,
				relPath,
				url,
				hash,
				replaces,
				kind
			});
		} catch (e) {
			if ((e as { kind?: string })?.kind !== 'wrong_kind') throw e;
			if (aside) await invoke('asset_move', { sourceId, from: aside, to: relPath });
			return block();
		}
		if (done) reloadImages();
		else worse('failed');
		return done ? hash : null;
	}

	async function upload(relPath: string, mine: AssetStat): Promise<string | null> {
		const asset: Record<string, string> = {
			source_id: sourceId,
			rel_path: relPath,
			hash: mine.hash
		};
		const loose = !linked.has(relPath);
		const { roles } = store.listing ?? {};
		if (roles) {
			const notes = await select<{ id: string }>(
				`SELECT d.id FROM asset_refs a JOIN documents d ON d.id = a.document_id
                 WHERE d.source_id = ?1 AND a.rel_path = ?2 AND d.deleted_at IS NULL`,
				[sourceId, relPath]
			);
			const note = notes.find((n) => roles[n.id] === 'editor');
			if (!note && !loose) return '';
			if (note) asset.document_id = note.id;
		}
		const res = await post('/assets/intent', { ...asset, size: mine.size, loose });
		if (res.status === 413) {
			worse('large');
			return '';
		}
		if (!res.ok) {
			refused(res.status);
			return null;
		}
		const { url } = await res.json();
		if (url) {
			await invoke('asset_upload', { sourceId, relPath, url });
			const committed = await post('/assets/commit', asset);
			if (!committed.ok) {
				refused(committed.status);
				return null;
			}
		}
		return mine.hash;
	}
}

/* ------------------------------- Scheduling ------------------------------- */

async function attempt(sourceId: string): Promise<SyncResult | null> {
	try {
		return await round(sourceId);
	} catch (e) {
		if (e instanceof Ended || (e instanceof Gone && cloudStatus.guest(sourceId))) {
			await endShare(sourceId);
			return null;
		}
		if (e instanceof Gone) {
			const clean = stores.get(sourceId)?.unsynced() === false;
			const path = await getSource(sourceId).then(
				(s) => s.path,
				() => null
			);
			const fold = (p: string) => p.replace(/\\/g, '/').toLowerCase();
			const home = fold(await join(await appDataDir(), 'synced'));
			if (clean && path && fold(path).startsWith(`${home}/`)) {
				await removeSource(sourceId, true).catch((err) =>
					console.error('removing a deleted source failed', sourceId, err)
				);
				await dropSync(sourceId);
			} else {
				await disableCloudSync(sourceId).catch(() => dropSync(sourceId));
				cloudStatus.stopped(sourceId, 'Sync turned off: the cloud copy was deleted');
			}
			return null;
		}
		if (e instanceof Refused) {
			console.error('sync turned off, the server refused this source');
			await disableCloudSync(sourceId);
			cloudStatus.stopped(sourceId, 'Sync turned off: this folder belongs to another account');
			return null;
		}
		if (e instanceof SignedOut) {
			await forget();
			return null;
		}
		if (e instanceof Unconfirmed) {
			cloudStatus.unconfirmed(sourceId);
			return null;
		}
		if (!(e instanceof Stale)) throw e;
		await invoke('sync_reset', { sourceId, epoch: e.epoch });
		stores.delete(sourceId);
		return attempt(sourceId);
	}
}

export async function relocateSource(
	sourceId: string,
	path: string,
	joining?: string,
	guest = false
): Promise<void> {
	const kept = guest && joining ? joining : sourceId;
	clearTimeout(timers.get(kept));
	timers.delete(kept);
	const settled = (running.get(kept) ?? Promise.resolve(null)).catch(() => null);
	const move = settled.then(() => moveSource(sourceId, path, joining, guest));
	moving.set(
		kept,
		move.catch(() => {})
	);
	try {
		await move;
	} finally {
		moving.delete(kept);
		stores.delete(kept);
		const cloud = await cloudConfig().catch(() => null);
		if (cloud?.sources.includes(kept)) requestSync(kept);
	}
}

export function syncNow(sourceId: string): Promise<SyncResult | null> {
	const held = moving.get(sourceId);
	if (held) return held.then(() => syncNow(sourceId));
	const active = running.get(sourceId);
	if (active) {
		again.add(sourceId);
		return active;
	}
	const run = attempt(sourceId)
		.catch((e) => {
			cloudStatus.failed(sourceId, e instanceof Offline);
			throw e;
		})
		.finally(() => {
			running.delete(sourceId);
			if (again.delete(sourceId))
				schedule(sourceId, quick(sourceId) ? SYNC_LIVE_MS : SYNC_DEBOUNCE_MS);
		});
	running.set(sourceId, run);
	return run;
}

async function report(sourceId: string, error: unknown): Promise<void> {
	const cloud = await cloudConfig().catch(() => null);
	if (!cloud?.sources.includes(sourceId)) stores.delete(sourceId);
	else if (!(error instanceof Offline)) console.error('sync failed', error);
}

function schedule(sourceId: string, wait: number): void {
	clearTimeout(timers.get(sourceId));
	timers.set(
		sourceId,
		setTimeout(() => {
			timers.delete(sourceId);
			syncNow(sourceId).catch((e) => report(sourceId, e));
		}, wait)
	);
}

function quick(sourceId: string): boolean {
	return together || !!cloudStatus.shares.get(sourceId)?.active;
}

export function requestSync(sourceId: string, edit = false): void {
	if (edit && timers.has(sourceId)) return;
	const wait = quick(sourceId) ? SYNC_LIVE_MS : SYNC_ALONE_MS;
	schedule(sourceId, edit ? wait : SYNC_DEBOUNCE_MS);
}

export async function savePageStyle(doc: MarkdownHandle, style: PageStyle): Promise<void> {
	await pageStyles.save(doc, doc.relPath, style);
	cloudStatus.changed(doc.source.id);
	requestSync(doc.source.id, true);
}

export function syncEdit(sourceId: string, docId: string): void {
	stores.get(sourceId)?.grown.add(docId);
	requestSync(sourceId, true);
}

async function requestAll(deep = true): Promise<void> {
	const cloud = await cloudConfig();
	for (const store of stores.values()) {
		store.assetsLook = true;
		if (deep) store.stale = true;
	}
	for (const id of cloud?.sources ?? []) requestSync(id);
	if (cloud) requestAccount(deep, true);
	noticeListener?.();
}

/* ----------------------- Account: views and settings ---------------------- */

type ViewConfig = Record<string, unknown>;

interface AccountRecord {
	account: string;
	views: Record<string, { rev: number; base: ViewConfig | null }>;
	files: string[];
	seen?: string[];
	refused?: string[];
	settings?: { rev: number; base: ViewConfig };
	notices?: ViewConfig;
}

const LOCAL_SETTINGS = [
	'cloud',
	'sync',
	'version',
	'indexing',
	'general.notification_toasts',
	'appearance.mica',
	'appearance.window_style',
	'appearance.ui_scale_percent'
];

const NOTICE_SETTINGS = 'notifications.';
const WHOLE_SETTINGS = ['shortcuts'];
const SEED_SETTINGS = [
	'appearance.mode',
	'appearance.accent',
	'appearance.compact_tabs',
	'appearance.compact_doc_header',
	'appearance.max_page_width',
	'appearance.max_view_width',
	'editor.font_size'
];

const VIEW_FILE = /^[0-9a-f]{64}(\.[a-z0-9]+)?$/;
const VIEW_TRIES = 3;

function sharedView(json: ViewConfig): ViewConfig {
	const { state: _state, accessed_at: _accessed, temporary: _temporary, ...config } = json;
	return config;
}

function mergeView(
	mine: ViewConfig | null,
	base: ViewConfig | null,
	theirs: ViewConfig | null
): ViewConfig | null {
	if (!base || !mine || equal(mine, base)) return theirs;
	if (!theirs) return mine;
	return mergeKeys(mine, base, theirs);
}

function flatSettings(value: object, prefix = '', out: ViewConfig = {}): ViewConfig {
	for (const [name, v] of Object.entries(value)) {
		const key = prefix + name;
		if (LOCAL_SETTINGS.includes(key)) continue;
		const nested = v && typeof v === 'object' && !Array.isArray(v) && !WHOLE_SETTINGS.includes(key);
		if (nested) flatSettings(v, `${key}.`, out);
		else out[key] = v;
	}
	return out;
}

function noticeSettings(from: ViewConfig): ViewConfig {
	return Object.fromEntries(Object.entries(from).filter(([k]) => k.startsWith(NOTICE_SETTINGS)));
}

async function applySettings(mine: ViewConfig, merged: ViewConfig, held: string[] = []) {
	const differing = [...new Set([...Object.keys(mine), ...Object.keys(merged)])].filter(
		(key) => !held.includes(key) && !equal(mine[key], merged[key])
	);
	for (const key of differing) {
		if (key in merged) await invoke('set_setting_global', { key, value: merged[key] });
		else await invoke('reset_setting_global', { key });
	}
	if (differing.length) await appSettings?.load();
}

async function syncNoticeSettings(
	cloud: CloudConfig,
	record: AccountRecord,
	keep: () => Promise<void>,
	mine: ViewConfig,
	full: boolean
): Promise<void> {
	if (!full && record.notices && equal(mine, record.notices)) return;
	const res = await call(cloud, '/settings');
	if (!res.ok) throw new Error(`settings failed with ${res.status}`);
	const theirs = noticeSettings(((await res.json()) as { config: ViewConfig }).config);
	const merged = record.notices ? mergeKeys(mine, record.notices, theirs) : { ...mine, ...theirs };
	if (!equal(merged, theirs)) {
		const put = await send(cloud, 'PUT', '/settings/notifications', { config: merged });
		if (!put.ok) throw new Error(`notification settings push failed with ${put.status}`);
	}
	await applySettings(mine, merged);
	record.notices = merged;
	await keep();
}

async function syncSettings(
	cloud: CloudConfig,
	record: AccountRecord,
	keep: () => Promise<void>,
	full: boolean
): Promise<void> {
	const raw = await invoke<{ sync?: { settings?: boolean } }>('get_all_settings');
	const all = flatSettings(raw);
	const defaults = flatSettings(await invoke<object>('get_default_settings'));
	const mine = Object.fromEntries(Object.entries(all).filter(([k, v]) => !equal(v, defaults[k])));
	if (raw.sync?.settings === false) {
		return syncNoticeSettings(cloud, record, keep, noticeSettings(mine), full);
	}
	if (!full && record.settings && equal(mine, record.settings.base)) return;
	if (!full && record.settings) {
		const put = await send(cloud, 'PUT', '/settings', { config: mine, rev: record.settings.rev });
		if (!put.ok && put.status !== 409) throw new Error(`settings push failed with ${put.status}`);
		if (put.ok) {
			record.settings = { rev: (await put.json()).rev, base: mine };
			record.notices = noticeSettings(mine);
			return keep();
		}
	}

	for (let tries = 0; tries < VIEW_TRIES; tries++) {
		const res = await call(cloud, '/settings');
		if (!res.ok) throw new Error(`settings failed with ${res.status}`);
		const theirs = (await res.json()) as { config: ViewConfig; rev: number };
		const saved = record.settings;
		const behind = theirs.rev !== saved?.rev;
		if (saved && !behind && equal(mine, saved.base)) return;
		let merged = mine;
		if (!saved) merged = { ...mine, ...theirs.config };
		else if (behind) {
			merged = mergeKeys(mine, saved.base, theirs.config);
			for (const key of WHOLE_SETTINGS) {
				const part = (from: ViewConfig) => (from[key] ?? {}) as Record<string, unknown>;
				const whole = mergeKeys(part(mine), part(saved.base), part(theirs.config));
				if (Object.keys(whole).length) merged[key] = whole;
				else delete merged[key];
			}
		}
		const held = saved ? SEED_SETTINGS : [];
		let rev = theirs.rev;
		if (!equal(merged, theirs.config)) {
			const put = await send(cloud, 'PUT', '/settings', { config: merged, rev });
			if (put.status === 409) continue;
			if (!put.ok) throw new Error(`settings push failed with ${put.status}`);
			rev = (await put.json()).rev;
		}
		await applySettings(mine, merged, held);
		const base = { ...merged };
		for (const key of held) {
			if (key in mine) base[key] = mine[key];
			else delete base[key];
		}
		record.settings = { rev, base };
		record.notices = noticeSettings(merged);
		await keep();
		return;
	}
}

function syncPlan(cloud: CloudConfig, full: boolean): Promise<void> {
	return plan.sync(
		{
			async read() {
				const res = await call(cloud, '/schedule');
				if (res.status === 404) return null;
				if (!res.ok) throw new Error(`plan failed with ${res.status}`);
				return res.json();
			},
			async write(config, rev) {
				const res = await send(cloud, 'PUT', '/schedule', { config, rev });
				if (res.status === 409) return null;
				if (!res.ok) throw new Error(`plan push failed with ${res.status}`);
				return (await res.json()).rev;
			}
		},
		full
	);
}

async function syncAccount(cloud: CloudConfig, full: boolean, join: boolean): Promise<void> {
	const text = await invoke<string | null>('account_sync_read');
	let record: AccountRecord | null = text ? JSON.parse(text) : null;
	if (record?.account !== cloud.account) record = { account: cloud.account, views: {}, files: [] };
	const kept = record;
	const keep = () => invoke<void>('account_sync_write', { text: JSON.stringify(kept) });
	const failed = await syncViews(cloud, kept, keep, full).catch((e) => e);
	if (failed instanceof SignedOut || failed instanceof Unconfirmed) throw failed;
	await syncPlan(cloud, full).catch((e) => {
		if (e instanceof SignedOut || e instanceof Unconfirmed) throw e;
		console.error('plan sync failed', e);
	});
	await syncSettings(cloud, kept, keep, full);
	if (join) await joinMissing(cloud, kept, keep);
	if (failed) throw failed;
}

async function joinMissing(
	cloud: CloudConfig,
	record: AccountRecord,
	keep: () => Promise<void>
): Promise<void> {
	const res = await call(cloud, '/sources');
	if (!res.ok) throw new Error(`source listing failed with ${res.status}`);
	const { sources: remote, shared = [] }: SourceListing = await res.json();
	await syncShares(cloud, remote, shared);
	const local = new Set((await invoke<Source[]>('get_sources')).map((s) => s.id));
	const seen = new Set(record.seen ?? []);
	const before = seen.size;
	for (const source of remote) {
		if (seen.has(source.id)) continue;
		if (!local.has(source.id)) {
			try {
				await joinCloudSource(source);
			} catch (e) {
				console.error('joining a source failed', source.id, e);
				continue;
			}
		}
		seen.add(source.id);
	}
	if (seen.size === before) return;
	record.seen = [...seen];
	await keep();
}

async function syncViews(
	cloud: CloudConfig,
	record: AccountRecord,
	keep: () => Promise<void>,
	full: boolean
): Promise<void> {
	const saved = record.views;

	const local = new Map<string, ViewConfig>();
	for (const file of await invoke<string[]>('app_views_read')) {
		try {
			const json = JSON.parse(file);
			if (typeof json?.id === 'string') local.set(json.id, json);
		} catch {
			continue;
		}
	}
	const shared = (id: string) => (local.has(id) ? sharedView(local.get(id)!) : null);
	const cover = (json: ViewConfig) =>
		typeof json.cover === 'string' ? json.cover.split('?')[0] : '';
	const edited = [...new Set([...local.keys(), ...Object.keys(saved)])].some(
		(id) => !record.refused?.includes(id) && !equal(shared(id), saved[id]?.base ?? null)
	);
	const unsent = [...local.values()].some(
		(json) => VIEW_FILE.test(cover(json)) && !record.files.includes(cover(json))
	);
	if (!full && !edited && !unsent) return;

	type Remote = { config: ViewConfig | null; rev: number };
	const remote = new Map<string, Remote>();
	if (full) {
		const listing = await call(cloud, '/views');
		if (!listing.ok) throw new Error(`view listing failed with ${listing.status}`);
		for (const v of (await listing.json()).views as (Remote & { id: string })[])
			remote.set(v.id, v);
	} else {
		for (const [id, v] of Object.entries(saved)) remote.set(id, { config: v.base, rev: v.rev });
	}

	let replaced = false;
	const write = async (id: string, config: ViewConfig | null) => {
		const mine = local.get(id);
		if (config) {
			const json: ViewConfig = { ...config, state: mine?.state ?? {} };
			if (mine?.accessed_at) json.accessed_at = mine.accessed_at;
			await invoke('app_view_write', { id, text: JSON.stringify(json, null, 2) });
			local.set(id, json);
		} else {
			await invoke('app_view_remove', { id });
			local.delete(id);
		}
		replaced = true;
	};

	const coverFiles = async (uploads: boolean) => {
		for (const json of local.values()) {
			const name = cover(json);
			if (!VIEW_FILE.test(name) || record.files.includes(name)) continue;
			try {
				const size = await invoke<number | null>('global_asset_size', { name });
				if ((size !== null) !== uploads) continue;
				const file = { source_id: null, rel_path: name, hash: name.slice(0, 64), size };
				const res = await send(cloud, 'POST', `/assets/${uploads ? 'intent' : 'url'}`, file);
				if (res.status === 404) continue;
				if (!res.ok && ![413, 429, 507].includes(res.status))
					throw new Error(`answered ${res.status}`);
				const url = res.ok ? (await res.json()).url : null;
				if (url && uploads) {
					await invoke('global_asset_upload', { name, url });
					const committed = await send(cloud, 'POST', '/assets/commit', file);
					if (!committed.ok) throw new Error(`commit answered ${committed.status}`);
				} else if (url) {
					await invoke('global_asset_download', { name, url });
					replaced = true;
				}
				record.files.push(name);
				await keep();
			} catch (e) {
				console.error('view file sync failed', name, e);
			}
		}
	};
	await coverFiles(true);

	for (const [id, json] of [...local]) {
		if (saved[id] || remote.has(id) || typeof json.unit !== 'string') continue;
		const twin = [...remote.values()].some((v) => v.config?.unit === json.unit);
		if (twin) await write(id, null);
	}

	for (const id of new Set([...local.keys(), ...remote.keys(), ...Object.keys(saved)])) {
		for (let tries = 0; tries < VIEW_TRIES && !record.refused?.includes(id); tries++) {
			const theirs = remote.get(id);
			if (!theirs) delete saved[id];
			const base = saved[id]?.base ?? null;
			const mine = shared(id);
			const behind = !!theirs && theirs.rev !== saved[id]?.rev;
			if (equal(mine, base) && !behind) break;
			const merged = behind ? mergeView(mine, base, theirs.config) : mine;
			let rev = theirs?.rev ?? 0;
			if (!theirs || !equal(merged, theirs.config)) {
				const res = await send(cloud, 'PUT', `/views/${id}`, { config: merged, rev });
				if (res.status === 409) {
					const { current } = await res.json();
					if (current) remote.set(id, current);
					else remote.delete(id);
					continue;
				}
				if (res.status === 403) {
					record.refused = [...(record.refused ?? []), id];
					await keep();
					break;
				}
				if (!res.ok) throw new Error(`view push failed with ${res.status}`);
				rev = (await res.json()).rev;
			}
			if (!equal(merged, mine)) await write(id, merged);
			saved[id] = { rev, base: merged };
			await keep();
			break;
		}
	}

	await coverFiles(false);
	if (replaced) appViewsReplaced();
}

let accountTimer: ReturnType<typeof setTimeout> | undefined;
let accountRun: Promise<void> | null = null;
let accountWanted: boolean | null = null;
let joinWanted = false;

function requestAccount(full: boolean, join = full): void {
	accountWanted = full || accountWanted === true;
	joinWanted ||= join;
	clearTimeout(accountTimer);
	accountTimer = setTimeout(() => void syncAccountNow(), SYNC_DEBOUNCE_MS);
}

export function syncSharesNow(): Promise<void> {
	accountWanted ??= false;
	joinWanted = true;
	return syncAccountNow();
}

export function syncAccountNow(): Promise<void> {
	if (accountRun) return accountRun;
	const full = accountWanted ?? true;
	const join = full || joinWanted;
	accountWanted = null;
	joinWanted = false;
	accountRun = cloudConfig()
		.then((cloud) => (cloud ? syncAccount(cloud, full, join) : undefined))
		.catch((e) => {
			if (e instanceof SignedOut) return forget();
			if (!(e instanceof Unconfirmed || e instanceof Offline))
				console.error('account sync failed', e);
		})
		.finally(() => {
			accountRun = null;
			if (accountWanted !== null) requestAccount(accountWanted);
		});
	return accountRun;
}

/* --------------------------- Signing in and out --------------------------- */

async function enter(
	kind: 'sign-in/email' | 'sign-up/email' | 'sign-in/email-otp',
	url: string,
	body: { name?: string; email: string; password?: string; otp?: string }
): Promise<void> {
	const base = url.replace(/\/+$/, '');
	const res = await fetch(`${base}/api/auth/${kind}`, {
		method: 'POST',
		cache: 'no-store',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
	const token = res.headers.get('set-auth-token');
	const answer = await res.json().catch(() => null);
	if (!res.ok || !token) throw new Error(answer?.message ?? `${kind} failed with ${res.status}`);
	const id: string | undefined = answer?.user?.id;
	const was = await cloudSetting();
	const other = was?.email !== body.email || was?.url !== base || (!!was?.id && was.id !== id);
	if (was?.email && other) {
		const sources = await invoke<Source[]>('get_sources');
		const account = was.id ?? null;
		for (const s of sources)
			if (s.synced && !s.account)
				await invoke('set_source_synced', { id: s.id, synced: !!account, account });
	}
	await saveCloud({ url: base, token, email: body.email, id });
	stores.clear();
	hangUp();
	cloudStatus.expired = false;
	await noteAccount();
	void listen();
	void requestAll();
}

export function signIn(url: string, email: string, password: string): Promise<void> {
	return enter('sign-in/email', url, { email, password });
}

export function signUp(url: string, email: string, password: string): Promise<void> {
	return enter('sign-up/email', url, { name: '', email, password });
}

export async function requestSignInCode(url: string, email: string): Promise<void> {
	await authPost(url, 'email-otp/send-verification-otp', { email, type: 'sign-in' });
}

export function signInWithCode(url: string, email: string, code: string): Promise<void> {
	return enter('sign-in/email-otp', url, { email, otp: code });
}

async function noteAccount(): Promise<void> {
	const cloud = await cloudSetting();
	const sources = await invoke<Source[]>('get_sources');
	cloudStatus.account(
		cloud?.url && cloud.token ? `${cloud.url} ${cloud.email ?? ''}` : null,
		sources.filter((s) => syncedTo(s, cloud?.id)).map((s) => s.id)
	);
	const me = cloud?.id ?? null;
	if (me !== cloudStatus.me) cloudStatus.name = '';
	cloudStatus.me = me;
	await plan.use(me).catch((e) => console.error('could not open the plan', e));
	cloudStatus.email = cloud?.email ?? '';
}

async function forget(expired = true): Promise<void> {
	const cloud = await cloudSetting();
	await saveCloud({ url: cloud?.url, email: cloud?.email, id: cloud?.id });
	for (const timer of timers.values()) clearTimeout(timer);
	timers.clear();
	clearTimeout(accountTimer);
	stores.clear();
	hangUp();
	cloudStatus.expired = expired;
	await noteAccount();
	noticeListener?.();
}

export async function signOut(): Promise<void> {
	const cloud = await cloudConfig();
	if (cloud) {
		await send(cloud, 'POST', '/api/auth/sign-out', {}).catch(() => {});
	}
	await forget(false);
}

export async function cloudAccount(): Promise<{ url: string; email: string; id: string } | null> {
	const cloud = await cloudSetting();
	if (!cloud?.url || !cloud.token) return null;
	const email = cloud.email ?? '';
	return { url: cloud.url, email, id: cloud.id ?? email };
}

export interface AccountStatus {
	email: string;
	confirmed: boolean;
	plan: string | null;
	plan_name?: string | null;
	storage: { used: number; limit: number };
}

export async function accountStatus(): Promise<AccountStatus | null> {
	const cloud = await cloudConfig();
	if (!cloud) return null;
	const res = await call(cloud, '/account').catch((e) => {
		if (e instanceof SignedOut) return null;
		throw e;
	});
	if (!res) {
		await forget();
		return null;
	}
	if (!res.ok) throw new Error(`account answered ${res.status}`);
	return res.json();
}

export interface StorageOverview {
	plan: { slug: string; name: string } | null;
	limit: number;
	used: number;
	trash: number;
	sources: { id: string; title: string; bytes: number; files: number; trash: number }[];
	largest: { source_id: string; rel_path: string; size: number; trashed: boolean }[];
}

export async function storageOverview(): Promise<StorageOverview | null> {
	const cloud = await cloudConfig();
	if (!cloud) return null;
	const res = await call(cloud, '/account/storage');
	if (!res.ok) throw new Error(`storage answered ${res.status}`);
	return res.json();
}

export async function clearStorageTrash(): Promise<number> {
	const cloud = await cloudConfig();
	if (!cloud) return 0;
	const res = await call(cloud, '/account/storage/trash', { method: 'DELETE' });
	if (!res.ok) throw new Error(`clearing the trash answered ${res.status}`);
	for (const store of stores.values()) {
		store.hold = null;
		store.assetsStale = true;
	}
	void requestAll();
	return (await res.json()).freed;
}

async function authPost(
	url: string,
	path: string,
	body: unknown,
	token?: string
): Promise<Response> {
	const res = await fetch(`${url.replace(/\/+$/, '')}/api/auth/${path}`, {
		method: 'POST',
		cache: 'no-store',
		headers: {
			'content-type': 'application/json',
			...(token ? { authorization: `Bearer ${token}` } : {})
		},
		body: JSON.stringify(body)
	});
	if (res.ok) return res;
	const message = (await res.json().catch(() => null))?.message;
	throw new Error(message ?? `${path} failed with ${res.status}`);
}

async function signedIn(): Promise<{ url: string; token: string; email: string; id?: string }> {
	const cloud = await cloudSetting();
	if (!cloud?.url || !cloud.token) throw new Error('not signed in');
	return { url: cloud.url, token: cloud.token, email: cloud.email ?? '', id: cloud.id };
}

export async function changePassword(current: string, next: string): Promise<void> {
	const { url, token, email, id } = await signedIn();
	const body = { currentPassword: current, newPassword: next, revokeOtherSessions: true };
	const res = await authPost(url, 'change-password', body, token);
	const fresh = res.headers.get('set-auth-token');
	if (!fresh) return;
	await saveCloud({ url, token: fresh, email, id });
	hangUp();
	void listen();
}

export async function displayName(): Promise<string> {
	const { url, token } = await signedIn();
	const res = await fetch(`${url}/api/auth/get-session`, {
		cache: 'no-store',
		headers: { authorization: `Bearer ${token}` }
	});
	if (!res.ok) throw new Error(`session answered ${res.status}`);
	return (await res.json())?.user?.name ?? '';
}

export async function setDisplayName(name: string): Promise<void> {
	const { url, token } = await signedIn();
	await authPost(url, 'update-user', { name }, token);
}

export interface CloudSession {
	id: string;
	current: boolean;
	agent: string;
	createdAt: string;
	seenAt: string;
}

interface SessionRow {
	id: string;
	token: string;
	userAgent: string | null;
	createdAt: string;
	updatedAt: string;
}

async function sessionRows(): Promise<{ rows: SessionRow[]; url: string; token: string }> {
	const { url, token } = await signedIn();
	const res = await fetch(`${url}/api/auth/list-sessions`, {
		cache: 'no-store',
		headers: { authorization: `Bearer ${token}` }
	});
	if (!res.ok) throw new Error(`sessions answered ${res.status}`);
	return { rows: await res.json(), url, token };
}

export async function listSessions(): Promise<CloudSession[]> {
	const { rows, token } = await sessionRows();
	return rows.map((row) => ({
		id: row.id,
		current: token.startsWith(row.token),
		agent: row.userAgent ?? '',
		createdAt: row.createdAt,
		seenAt: row.updatedAt
	}));
}

export async function signOutSession(id: string): Promise<void> {
	const { rows, url, token } = await sessionRows();
	const row = rows.find((r) => r.id === id);
	if (row) await authPost(url, 'revoke-session', { token: row.token }, token);
}

export async function signOutEverywhereElse(): Promise<void> {
	const { url, token } = await signedIn();
	await authPost(url, 'revoke-other-sessions', {}, token);
}

async function accountPost(path: string, body: unknown): Promise<void> {
	const { url, token } = await signedIn();
	const res = await fetch(`${url}/account/${path}`, {
		method: 'POST',
		cache: 'no-store',
		headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
		body: JSON.stringify(body)
	});
	if (res.ok) return;
	const message = (await res.json().catch(() => null))?.message;
	throw new Error(message ?? `${path} answered ${res.status}`);
}

export async function requestAccountDeletion(): Promise<void> {
	await accountPost('delete-code', {});
}

export async function deleteAccount(code: string): Promise<void> {
	await accountPost('delete', { code });
	for (const id of (await cloudConfig())?.sources ?? []) await disableCloudSync(id);
	await forget(false);
}

export async function confirmEmail(code: string): Promise<void> {
	const cloud = await cloudSetting();
	if (!cloud?.url || !cloud.token || !cloud.email) throw new Error('not signed in');
	await authPost(
		cloud.url,
		'email-otp/verify-email',
		{ email: cloud.email, otp: code },
		cloud.token
	);
	void requestAll();
}

export async function resendConfirmation(): Promise<void> {
	const cloud = await invoke<CloudSetting | null>('get_setting', { key: 'cloud' });
	if (!cloud?.url || !cloud.email) throw new Error('not signed in');
	const body = { email: cloud.email, type: 'email-verification' };
	await authPost(cloud.url, 'email-otp/send-verification-otp', body);
}

export async function requestPasswordReset(url: string, email: string): Promise<void> {
	await authPost(url, 'email-otp/request-password-reset', { email });
}

export async function resetPassword(
	url: string,
	email: string,
	code: string,
	password: string
): Promise<void> {
	await authPost(url, 'email-otp/reset-password', { email, otp: code, password });
	await signIn(url, email, password);
}

/* --------------------------------- Sources -------------------------------- */

export interface CloudSource {
	id: string;
	title: string;
	config?: Partial<SourceConfig>;
}

export async function listCloudSources(): Promise<CloudSource[]> {
	const cloud = await cloudConfig();
	if (!cloud) throw new Error('Not signed in');
	const res = await call(cloud, '/sources');
	if (!res.ok) throw new Error(`source listing failed with ${res.status}`);
	return (await res.json()).sources;
}

export class CloudTwin extends Error {
	constructor(readonly source: CloudSource) {
		super(`a copy of ${source.title}`);
	}
}

export async function enableCloudSync(sourceId: string, separate = false): Promise<void> {
	const own = await listCloudSources();
	if (own.some((s) => s.id === sourceId)) return startSync(sourceId);
	if (!separate) {
		const { path } = await getSource(sourceId);
		for (const s of own)
			if (await invoke<boolean>('is_source_folder', { path, id: s.id })) throw new CloudTwin(s);
	}
	await flushAll();
	const ids = await invoke<Record<string, string>>('reroll_source', { id: sourceId });
	try {
		await rerollSaved(ids[sourceId], ids);
		await plan.rename(ids);
		await startSync(ids[sourceId]);
		await reconcileSource(ids[sourceId]);
	} finally {
		location.reload();
	}
}

export async function mergeIntoCloud(sourceId: string, twin: CloudSource): Promise<void> {
	await flushAll();
	const sources = await listSources();
	const held = sources.find((s) => s.id === twin.id);
	if (held) {
		await relocateSource(sourceId, held.path, twin.id, true);
		if (!held.synced) await startSync(twin.id);
		return;
	}
	const { path } = await getSource(sourceId);
	const home = (await getDefaultSourceId()) === sourceId;
	await removeSource(sourceId);
	await joinCloudSource(twin, path);
	if (home) await setDefaultSource(twin.id);
}

const ANY_ID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

async function rerollSaved(sourceId: string, ids: Record<string, string>): Promise<void> {
	const swap = (text: string) => text.replace(ANY_ID, (id) => ids[id] ?? id);
	const rows = await select<{ id: string }>(
		`SELECT id FROM folders WHERE view = 1 AND source_id = ?1`,
		[sourceId]
	);
	const projects = new Map<string, string>();
	for (const relDir of rows.map((r) => folderIdPath(r.id))) {
		const text = await invoke<string | null>('view_file_read', { sourceId, relDir });
		const id = text && /"id":\s*"([^"]+)"/.exec(text)?.[1];
		if (!text || !id) continue;
		ids[id] = uuidv4();
		projects.set(relDir, text);
	}
	for (const [relDir, text] of projects)
		await invoke('view_file_write', { sourceId, relDir, text: swap(text) });
	for (const text of await invoke<string[]>('app_views_read')) {
		const next = swap(text);
		if (next !== text) await invoke('app_view_write', { id: JSON.parse(next).id, text: next });
	}
	await rewriteAppState(swap);
}

async function startSync(sourceId: string): Promise<void> {
	const account = (await cloudSetting())?.id ?? null;
	await invoke('set_source_synced', { id: sourceId, synced: true, account });
	await noteAccount();
	cloudStatus.begin(sourceId);
	revive.add(sourceId);
	void listen();
	requestSync(sourceId);
}

export async function disableCloudSync(sourceId: string): Promise<void> {
	await invoke('set_source_synced', { id: sourceId, synced: false });
	await dropSync(sourceId);
}

async function dropSync(sourceId: string): Promise<void> {
	cloudStatus.clear(sourceId);
	await noteAccount();
	clearTimeout(timers.get(sourceId));
	timers.delete(sourceId);
	stores.delete(sourceId);
}

export async function removeSyncedSource(sourceId: string): Promise<void> {
	await disableCloudSync(sourceId).catch(() => dropSync(sourceId));
	await running.get(sourceId)?.catch(() => {});
	await removeSource(sourceId, true);
}

export async function deleteCloudSource(sourceId: string): Promise<void> {
	const cloud = await cloudConfig();
	if (!cloud) throw new Error('Not signed in');
	const res = await call(cloud, `/sources/${sourceId}`, { method: 'DELETE' });
	if (!res.ok && res.status !== 404) throw new Error(`source delete failed with ${res.status}`);
	await removeSyncedSource(sourceId);
}

export async function joinCloudSource(remote: CloudSource, path?: string): Promise<void> {
	const name = sanitizeSegment(remote.title) || 'Synced';
	await mountSource(remote, path ?? (await join(await appDataDir(), 'synced', remote.id, name)));
	await startSync(remote.id);
}

async function mountSource(remote: CloudSource, target: string): Promise<void> {
	const usable =
		(await invoke<boolean>('is_empty_dir', { path: target })) ||
		(await invoke<boolean>('is_source_folder', { path: target, id: remote.id }));
	if (!usable) throw new Error('A synced source needs an empty folder');
	const config = {
		note_location: remote.config?.note_location ?? '',
		asset_location: remote.config?.asset_location ?? ''
	};
	await createSource(target, remote.title, config, remote.id);
}

/* --------------------------------- Sharing -------------------------------- */

interface SourceListing {
	sources: (CloudSource & { shared?: boolean })[];
	shared?: (CloudSource & { owner: Person; roots: ShareRoot[] })[];
}

type People = Pick<Share, 'owner' | 'editors_share' | 'grants'>;

export type ShareTarget = { folder_id: string } | { document_id: string };

class ShareProblem extends Error {}

export function describeShareError(e: unknown): string {
	if (e instanceof ShareProblem) return e.message;
	if (e instanceof CloudTwin)
		return `This folder is a copy of ${e.source.title || 'Untitled'}. Turn on its sync from the Sources page first.`;
	if (e instanceof Offline) return "The server can't be reached. Check your connection.";
	if (e instanceof SignedOut) return 'You were signed out. Sign in again to share.';
	if (e instanceof Unconfirmed) return 'Confirm your email before sharing.';
	return "That didn't work. Try again in a moment.";
}

async function loadShares(): Promise<void> {
	for (const { id } of await listSources()) {
		const share = await invoke<Share | null>('share_load', { sourceId: id }).catch(() => null);
		if (share) cloudStatus.shares.set(id, share);
	}
}

async function saveShare(sourceId: string, share: Share | null): Promise<void> {
	if (share) cloudStatus.shares.set(sourceId, share);
	else cloudStatus.shares.delete(sourceId);
	await invoke('share_save', { sourceId, state: share });
}

async function peopleIn(cloud: CloudConfig, sourceId: string): Promise<People> {
	const res = await call(cloud, `/sources/${sourceId}/grants`);
	if (!res.ok) throw new Error(`share listing failed with ${res.status}`);
	const { owner, editors_share, grants }: People = await res.json();
	return { owner, editors_share, grants };
}

async function syncShares(
	cloud: CloudConfig,
	own: SourceListing['sources'],
	theirs: NonNullable<SourceListing['shared']>
): Promise<void> {
	const local = new Map((await listSources()).map((s) => [s.id, s]));
	const home = await join(await appDataDir(), 'shared');
	for (const { id, title, config, owner, roots } of theirs) {
		const held = local.get(id);
		if (held && !cloudStatus.guest(id) && !held.path.startsWith(home)) continue;
		try {
			const people = await peopleIn(cloud, id);
			const name = sanitizeSegment(title) || 'Shared';
			if (!held) await mountSource({ id, title, config }, await join(home, id, name));
			else if (!cloudStatus.guest(id)?.active) await new SourceStore(id).forgetDeletions();
			const asset_location = config?.asset_location;
			if (held && asset_location != null && held.asset_location !== asset_location)
				await updateSource(id, { note_location: held.note_location, asset_location });
			await saveShare(id, { ...people, mine: false, active: true, owner, roots });
			if (!held?.synced) await startSync(id);
		} catch (e) {
			if (e instanceof SignedOut || e instanceof Offline) throw e;
			console.error('joining a share failed', id, e);
		}
	}
	for (const [id, share] of [...cloudStatus.shares]) {
		if (share.mine && !own.some((s) => s.id === id && s.shared)) await saveShare(id, null);
		if (!share.mine && share.active && !theirs.some((s) => s.id === id)) await endShare(id);
	}
	for (const { id, shared } of own) {
		if (!shared || !local.has(id) || cloudStatus.guest(id)) continue;
		await saveShare(id, { ...(await peopleIn(cloud, id)), mine: true, active: true, roots: [] });
	}
}

async function endShare(sourceId: string): Promise<void> {
	const share = cloudStatus.guest(sourceId);
	if (!share) return;
	const roots: ShareRoot[] = [];
	for (const r of share.roots) if ((await rootRows(sourceId, r)).length) roots.push(r);
	if (!roots.length) {
		await disableCloudSync(sourceId).catch(() => dropSync(sourceId));
		await removeSource(sourceId, true);
		cloudStatus.shares.delete(sourceId);
		return;
	}
	await saveShare(sourceId, { ...share, roots, active: false });
	await disableCloudSync(sourceId).catch(() => dropSync(sourceId));
}

async function sharing(): Promise<CloudConfig> {
	const cloud = await cloudConfig();
	if (!cloud) throw new SignedOut();
	return cloud;
}

export async function contacts(): Promise<Person[]> {
	const res = await call(await sharing(), '/contacts');
	if (!res.ok) throw new Error(`contacts failed with ${res.status}`);
	return (await res.json()).contacts;
}

export async function refreshShare(sourceId: string): Promise<void> {
	const cloud = await sharing();
	const people = await peopleIn(cloud, sourceId);
	const guest = cloudStatus.guest(sourceId);
	if (guest) await saveShare(sourceId, { ...guest, ...people });
	else if (!people.grants.length) await saveShare(sourceId, null);
	else await saveShare(sourceId, { ...people, mine: true, active: true, roots: [] });
}

export async function shareWith(
	sourceId: string,
	target: ShareTarget,
	email: string,
	role: Role
): Promise<void> {
	const cloud = await sharing();
	if (email.toLowerCase() === (await cloudSetting())?.email?.toLowerCase())
		throw new ShareProblem("That's your own address. You already have access.");
	const body = { ...target, email, role };
	const post = () => send(cloud, 'POST', `/sources/${sourceId}/grants`, body);
	let res = await post();
	if (res.status === 404) {
		await syncNow(sourceId);
		res = await post();
	}
	if (res.status === 400) throw new ShareProblem("That email address doesn't look right.");
	if (res.status === 403) throw new ShareProblem("You can't share this one. Ask its owner.");
	if (res.status === 404) throw new ShareProblem("This hasn't synced yet. Try again in a moment.");
	if (res.status === 409) throw new ShareProblem('They already own this.');
	if (!res.ok) throw new Error(`sharing failed with ${res.status}`);
	await refreshShare(sourceId);
}

async function dropGrant(sourceId: string, grantId: string): Promise<void> {
	const path = `/sources/${sourceId}/grants/${grantId}`;
	const res = await call(await sharing(), path, { method: 'DELETE' });
	if (res.status === 403) throw new ShareProblem("You can't remove this person. Ask the owner.");
	if (!res.ok && res.status !== 404) throw new Error(`unsharing failed with ${res.status}`);
}

export async function unshare(sourceId: string, grantId: string): Promise<void> {
	await dropGrant(sourceId, grantId);
	await refreshShare(sourceId);
}

export async function setEditorsShare(sourceId: string, editors_share: boolean): Promise<void> {
	const res = await send(await sharing(), 'PUT', `/sources/${sourceId}/sharing`, { editors_share });
	if (!res.ok) throw new Error(`sharing setting failed with ${res.status}`);
	await refreshShare(sourceId);
}

export async function restoreShared(sourceId: string, docId: string): Promise<void> {
	await running.get(sourceId)?.catch(() => {});
	const store = stores.get(sourceId);
	if (!store) throw new Error('this source is not syncing');
	await store.restore(docId);
	await syncNow(sourceId);
}

export async function leaveShare(sourceId: string, root: ShareRoot): Promise<void> {
	const share = cloudStatus.guest(sourceId);
	if (!share) return;
	if (share.active) await dropGrant(sourceId, root.id);
	const roots = share.roots.filter((r) => r.id !== root.id);
	if (!roots.length) {
		await removeSyncedSource(sourceId);
		cloudStatus.shares.delete(sourceId);
		return;
	}
	await saveShare(sourceId, { ...share, roots });
	if (share.active) {
		const store = stores.get(sourceId);
		if (store) store.stale = true;
		requestSync(sourceId);
		return;
	}
	const store = new SourceStore(sourceId);
	await store.docs();
	for (const r of await rootRows(sourceId, root))
		if (!roots.some((other) => covers(other, r.rel_path, r.id))) await store.leave(r.id);
}

type RootRow = Pick<LocalRow, 'id' | 'title' | 'rel_path' | 'properties' | 'created_at'> & {
	document_type: string;
	tags: string;
};

async function copyRows(sourceId: string): Promise<RootRow[]> {
	return select<RootRow>(
		`SELECT d.id, d.title, d.rel_path, d.properties, d.created_at, d.document_type,
                (SELECT json_group_array(t.slug)
                 FROM document_tags dt JOIN tags t ON t.id = dt.tag_id
                 WHERE dt.document_id = d.id) AS tags
         FROM documents d
         WHERE d.source_id = ?1 AND d.deleted_at IS NULL AND d.mtime IS NOT NULL`,
		[sourceId]
	);
}

async function rootRows(sourceId: string, root: ShareRoot): Promise<RootRow[]> {
	return (await copyRows(sourceId)).filter((r) => covers(root, r.rel_path, r.id));
}

async function copyNote(
	sourceId: string,
	row: RootRow,
	target: Source,
	rel: string,
	share?: SourceStore
): Promise<MarkdownHandle> {
	const raw = await invoke<string>('read_document', { sourceId, relPath: row.rel_path });
	const held = share
		? await invoke<Record<string, { theirs: string[] }>>('sync_load', { sourceId })
		: {};
	const { body, skipped } = await invoke<{ body: string; skipped: string[] }>('copy_body_files', {
		sourceId,
		newSourceId: target.id,
		body: MarkdownHandle.deserialize(raw).body,
		skip: held[row.id]?.theirs ?? [],
		suffix: share ? uuidv4().slice(0, 4) : null
	});
	const title = rel.split('/').pop()!.replace(/\.md$/i, '');
	const tags = (JSON.parse(row.tags) as string[]).map(tagId);
	const copy = await MarkdownHandle.create(target, title, rel, tags, JSON.parse(row.properties));
	try {
		if (share) {
			// todo: consider if we want a prompt to clear history when moving to a shared location
			await copyHistory({ id: row.id, source: { id: sourceId } }, copy);
			if (skipped.length) await share.markTheirs(copy.id, rel, row.created_at, skipped);
		}
		await copy.saveContent(body);
		await copy.saveMeta({ createdAt: new Date(row.created_at) });
		await pageStyles.copy({ id: row.id, source: { id: sourceId } }, copy, rel);
	} catch (e) {
		await dropCopy(copy).catch((err) => console.error('removing a failed copy failed', err));
		throw e;
	}
	return copy;
}

export async function dropCopy(copy: MarkdownHandle): Promise<void> {
	if (await copy.delete()) await invoke('purge_document', { id: copy.id });
}

async function copyOne(
	doc: DocRef,
	target: Source,
	dir: string,
	share?: SourceStore
): Promise<MarkdownHandle> {
	await flushAll();
	const row = (await copyRows(doc.source.id)).find((r) => r.id === doc.id);
	if (!row) throw new Error('this note has no file to copy');
	const rel = await MarkdownHandle.uniqueRelPath(target, dir, row.title);
	const properties = JSON.parse(row.properties);
	const was = row.rel_path.split('/').slice(0, -1).join('/');
	for (const key of await leftProjectKeys(
		{ sourceId: doc.source.id, dir: was },
		{ sourceId: target.id, dir }
	))
		delete properties.views?.[key];
	const copied = { ...row, properties: JSON.stringify(properties) };
	return copyNote(doc.source.id, copied, target, rel, share);
}

export async function copyToNotes(doc: DocRef, folder: string): Promise<MarkdownHandle> {
	const target = await getSource(folderIdSource(folder));
	if (cloudStatus.guest(target.id)) throw new ShareProblem('Pick a folder in your own notes.');
	return copyOne(doc, target, folderIdPath(folder));
}

export async function copyIntoShare(
	doc: DocRef,
	target: Source,
	dir: string
): Promise<MarkdownHandle> {
	const store = stores.get(target.id) ?? new SourceStore(target.id);
	stores.set(target.id, store);
	return copyOne(doc, target, dir, store);
}

export async function sendShareCopy(copy: MarkdownHandle): Promise<boolean> {
	const sourceId = copy.source.id;
	for (let n = 0; n < 3; n++) {
		const result = await syncNow(sourceId);
		if (stores.get(sourceId)?.landed(copy.id)) return true;
		if (!result) break;
		const stuck = result.stuck.find((s) => s.id === copy.id);
		if (stuck?.why === 'denied') return false;
		if (stuck) break;
	}
	throw new ShareProblem("The note couldn't be sent, so it stays where it is. Try again later.");
}

export async function adoptShare(sourceId: string, root: ShareRoot): Promise<Source> {
	const target = await creationSource();
	if (!target) throw new ShareProblem('Add a source first, so there is a place to move this to.');
	const from = await getSource(sourceId);
	const rows = await rootRows(sourceId, root);
	let top = '';
	if (root.folder_id) {
		const name = root.path.split('/').pop() || sourceName(from);
		top = name;
		for (let n = 2; await exists(`${target.path}/${top}`); n++) top = `${name} ${n}`;
	}
	const placed = (rel: string) => `${top}/${root.path ? rel.slice(root.path.length + 1) : rel}`;
	const carry = async (rel: string, to: string) => {
		const dest = `${target.path}/${to}`;
		if ((await exists(dest)) || !(await exists(`${from.path}/${rel}`))) return;
		await mkdir(dest.slice(0, dest.lastIndexOf('/')), { recursive: true });
		await copyFile(`${from.path}/${rel}`, dest);
	};
	for (const r of rows) {
		if (r.document_type !== 'md') {
			await carry(r.rel_path, root.folder_id ? placed(r.rel_path) : r.rel_path);
			continue;
		}
		const rel = root.folder_id
			? placed(r.rel_path)
			: await MarkdownHandle.uniqueRelPath(target, defaultNoteDir(target), r.title);
		await copyNote(sourceId, r, target, rel);
	}
	if (root.folder_id) {
		const relDir = root.path;
		const text = await invoke<string | null>('view_file_read', { sourceId, relDir });
		if (text) {
			await invoke('make_dir', { path: target.path, rel: top });
			const view = { ...JSON.parse(text), id: uuidv4(), unit: folderId(target.id, top) };
			await invoke('view_file_write', {
				sourceId: target.id,
				relDir: top,
				text: JSON.stringify(view, null, 2)
			});
		}
	}
	await leaveShare(sourceId, root);
	requestReconcile(target.id);
	return target;
}

/* ------------------------------- Live socket ------------------------------ */

function deliver(
	store: SourceStore,
	cursors: Cursor[],
	changes: { doc_id: string; hash: string; bytes: string }[]
): boolean {
	const listing = store.listing;
	if (!listing || !cursors.every((c) => listing.documents.has(c.id))) return false;
	for (const { id, before, after } of cursors) {
		const got = changes.filter((c) => c.doc_id === id).map((c) => ({ ...c, seq: after }));
		const held = store.delivered.get(id);
		const joins = held?.after === before;
		store.delivered.set(id, {
			before: joins ? held.before : before,
			after,
			changes: joins ? [...held.changes, ...got] : got
		});
		const row = listing.documents.get(id)!;
		row.seq = Math.max(row.seq ?? 0, after);
	}
	return true;
}

let socket: WebSocket | null = null;
let live = false;
let heard = false;
let together = false;
const strangers = new Set<string>();

interface LiveListener {
	up(): void;
	down(): void;
	hear(message: LiveMessage): void;
}

export interface LiveMessage {
	here?: { doc: string; id: string; user: string; name: string; at: Place | null };
	away?: { doc: string; id: string };
}

let liveListener: LiveListener | null = null;

export function onLive(listener: LiveListener): void {
	liveListener = listener;
	if (heard) listener.up();
}

export function sayLive(message: object): void {
	if (heard) socket?.send(JSON.stringify(message));
}

function hangUp(): void {
	const ws = socket;
	socket = null;
	heard = together = false;
	liveListener?.down();
	ws?.close();
}

async function listen(): Promise<void> {
	const cloud = await cloudConfig();
	if (!live || socket || !cloud) return;
	const ws = new WebSocket(`${cloud.url.replace(/^http/, 'ws')}/live?client=${CLIENT}`);
	socket = ws;
	ws.onopen = () => ws.send(cloud.token);
	ws.onmessage = (e) => {
		const message = JSON.parse(e.data);
		if (message.here || message.away) return liveListener?.hear(message);
		if (message.notifications) return noticeListener?.();
		const { ready, devices, source, assets, account, cursors, changes } = message;
		if (ready) {
			heard = true;
			liveListener?.up();
			return void requestAll();
		}
		if (devices) {
			together = devices > 1;
			if (together) for (const id of [...timers.keys()]) schedule(id, SYNC_LIVE_MS);
			return;
		}
		if (account) return requestAccount(true);
		if (assets && stores.has(source)) stores.get(source)!.assetsStale = true;
		if (!cloudStatus.synced.has(source)) {
			if (strangers.has(source) && !cloudStatus.guest(source)) return;
			strangers.add(source);
			return requestAccount(false, true);
		}
		const store = stores.get(source);
		if (store && !(changes && deliver(store, cursors, changes))) store.stale = true;
		syncNow(source).catch((err) => report(source, err));
	};
	ws.onclose = () => {
		if (socket !== ws) return;
		socket = null;
		heard = together = false;
		liveListener?.down();
		if (live) setTimeout(() => void listen(), LIVE_RETRY_MS);
	};
}

/* ------------------------------ Notifications ----------------------------- */

export interface CloudNotice {
	id: number;
	kind: string;
	actor: { id: string; name: string | null } | null;
	source_id: string | null;
	document_id: string | null;
	folder_id: string | null;
	title: string;
	created_at: string;
	read_at: string | null;
}

export interface NoticePage {
	account: string;
	notifications: CloudNotice[];
	more: boolean;
	unread: number;
}

let noticeListener: (() => void) | null = null;

export function onNotices(listener: () => void): () => void {
	noticeListener = listener;
	return () => (noticeListener = null);
}

export async function fetchNotices(before?: number): Promise<NoticePage | 'signed-out' | null> {
	const cloud = await cloudConfig();
	if (!cloud) return 'signed-out';
	try {
		const res = await call(cloud, `/notifications${before ? `?before=${before}` : ''}`);
		if (res.status === 404) return null;
		if (!res.ok) throw new Error(`notifications failed with ${res.status}`);
		return { account: cloud.account, ...(await res.json()) };
	} catch (e) {
		if (e instanceof Offline || e instanceof SignedOut || e instanceof Unconfirmed) return null;
		throw e;
	}
}

export async function sendNoticesRead(ids: number[] | 'all'): Promise<void> {
	const cloud = await cloudConfig();
	if (!cloud) return;
	const body = ids === 'all' ? { all: true } : { ids };
	const res = await send(cloud, 'POST', '/notifications/read', body);
	if (!res.ok) throw new Error(`marking notifications read failed with ${res.status}`);
}

/* ---------------------------------- Start --------------------------------- */

export function startCloudSync(): () => void {
	const changed = (sourceId: string) => {
		cloudStatus.changed(sourceId);
		requestSync(sourceId, true);
	};
	const offAppend = onHistoryAppend((sourceId, docId) => {
		stores.get(sourceId)?.grown.add(docId);
		changed(sourceId);
	});
	const offReconciled = onSourceReconciled((sourceId) => {
		const store = stores.get(sourceId);
		if (store) store.assetsLook = true;
		requestSync(sourceId, true);
	});
	const offViews = onViewFileChange(changed);
	const offAppViews = onAppViewChange(() => requestAccount(false));
	const offSettings = onSettingChange(() => requestAccount(false));
	const offPlan = plan.onChange(() => requestAccount(false));
	let polls = 0;
	const poll = setInterval(
		() => void requestAll(!heard || ++polls % SYNC_DEEP_POLLS === 0),
		SYNC_POLL_MS
	);
	live = true;
	void loadShares()
		.catch((e) => console.error('could not read what is shared', e))
		.then(() => {
			if (!live) return;
			void noteAccount();
			void requestAll();
			void listen();
			settleRepeats().catch((e) => console.error('could not settle repeats', e));
		});
	return () => {
		offAppend();
		offReconciled();
		offViews();
		offAppViews();
		offSettings();
		offPlan();
		clearInterval(poll);
		clearTimeout(accountTimer);
		live = false;
		hangUp();
		for (const timer of timers.values()) clearTimeout(timer);
		timers.clear();
	};
}
