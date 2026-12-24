import { invoke } from '@tauri-apps/api/core';
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';

export interface Source {
	id: string;
	title: string;
	path: string;
	created_at: string;
	accessed_at: string;
	synced: boolean;
	account?: string | null;
	note_location: string;
	asset_location: string;
	ignore: string[];
}

export interface SourceConfig {
	note_location: string;
	asset_location: string;
}

/** A source's display name is just its folder (the basename of its path). */
export function sourceName(source: Pick<Source, 'path' | 'title'>): string {
	return source.path.split(/[\\/]/).filter(Boolean).pop() || source.title;
}

export function defaultNoteDir(source: Pick<Source, 'note_location'>): string {
	return source.note_location.replace(/^[\\/]+|[\\/]+$/g, '');
}

export function syncedTo(source: Source, account: string | null | undefined): boolean {
	return source.synced && (!source.account || source.account === account);
}

function known(source: Source): Source {
	paths.set(source.id, source.path);
	return { ...source, synced: syncedTo(source, cloudStatus.me) };
}

const paths = new Map<string, string>();

export function knownSourcePath(id: string): string | undefined {
	return paths.get(id);
}

export async function getSource(id: string): Promise<Source> {
	const result = await invoke<Source | null>('get_source_by_id', { id });
	if (!result) throw new Error(`Source not found: ${id}`);
	return known(result);
}

export async function listSources(): Promise<Source[]> {
	return (await invoke<Source[]>('get_sources')).map(known);
}

export async function externalSync(path: string): Promise<string | null> {
	return await invoke<string | null>('external_sync', { path });
}

export async function getDefaultSourceId(): Promise<string | null> {
	return await invoke<string | null>('get_default_source_id');
}

export async function setDefaultSource(id: string | null): Promise<void> {
	await invoke('set_default_source', { id });
}

export function pickCreationSource(
	sources: Source[],
	defaultId: string | null
): Source | undefined {
	const own = sources.filter((s) => !cloudStatus.guest(s.id));
	return own.find((s) => s.id === defaultId) ?? own[0];
}

export async function creationSource(): Promise<Source | undefined> {
	const [sources, defaultId] = await Promise.all([listSources(), getDefaultSourceId()]);
	return pickCreationSource(sources, defaultId);
}

export async function touchSource(id: string): Promise<void> {
	await invoke('touch_source', { id });
}

export async function removeSource(id: string, trash = false): Promise<void> {
	const source = trash ? (await listSources()).find((s) => s.id === id) : undefined;
	await invoke('delete_source', { id });
	await syncWatchers();
	if (source) await invoke('trash_folder', { path: source.path });
}

export async function createSource(
	path: string,
	title: string,
	config: SourceConfig,
	id?: string
): Promise<Source> {
	const source = await invoke<Source>('create_source', {
		path,
		title,
		noteLocation: config.note_location,
		assetLocation: config.asset_location,
		id
	});
	await syncWatchers();
	return source;
}

export async function isEmptyDir(path: string): Promise<boolean> {
	return await invoke<boolean>('is_empty_dir', { path });
}

export async function listDirs(path: string): Promise<string[]> {
	return await invoke<string[]>('list_dirs', { path });
}

export async function makeDir(path: string, rel: string): Promise<void> {
	await invoke('make_dir', { path, rel });
}

export async function updateSource(id: string, config: SourceConfig): Promise<void> {
	await invoke('update_source', {
		id,
		noteLocation: config.note_location,
		assetLocation: config.asset_location
	});
}

export async function moveSource(
	id: string,
	path: string,
	joining?: string,
	guest = false
): Promise<void> {
	const held = new Set([id, joining]);
	const rest = (await listSources()).filter((s) => !held.has(s.id));
	const [kept, dropped] = guest && joining ? [joining, id] : [id, joining];
	const takesDefault = !!dropped && (await getDefaultSourceId()) === dropped;
	await invoke('set_watched_paths', { targets: rest.map((s) => ({ id: s.id, path: s.path })) });
	try {
		await invoke('move_source', { id, path, joining, guest: kept !== id });
		if (dropped) await invoke('delete_source', { id: dropped });
		if (takesDefault) await setDefaultSource(kept);
	} finally {
		await syncWatchers();
	}
	requestReconcile(kept);
}

export async function updateSourcePath(id: string, path: string): Promise<void> {
	await invoke('update_source_path', { id, path });
	await syncWatchers();
	requestReconcile(id);
}

export interface FsChange {
	rel_path: string;
	mtime: number | null;
	is_dir: boolean;
}

export interface FsChanged {
	source_id: string;
	changes: FsChange[];
}

export async function reconcileSource(id: string): Promise<void> {
	await invoke('reconcile_source', { id });
}

export async function checkSources(): Promise<[string, boolean][]> {
	return await invoke<[string, boolean][]>('check_sources');
}

export async function syncWatchers(): Promise<void> {
	const sources = await listSources();
	await invoke('set_watched_paths', {
		targets: sources.map((s) => ({ id: s.id, path: s.path }))
	});
}

async function rewatchSource(id: string): Promise<void> {
	const sources = await listSources();
	const targets = sources.map((s) => ({ id: s.id, path: s.path }));
	await invoke('set_watched_paths', { targets: targets.filter((t) => t.id !== id) });
	await invoke('set_watched_paths', { targets });
}

// in my testing this is long enough to not double-trigger with a git commit
// lol
const RECONCILE_DEBOUNCE_MS = 500;
// on slow machines (e.g. laptop on low battery) this is needed to stop alt tab from giving annoying
// cpu spike
const FOCUS_DWELL_MS = 1000;
const reconcileTimers = new Map<string, ReturnType<typeof setTimeout>>();
const reconcileScans = new Set<string>();

const selfWrites = new Map<string, number>();

const selfWriteListeners = new Set<(sourceId: string, relPath: string) => void>();

export function noteSelfWrite(sourceId: string, relPath: string, mtime: number): void {
	selfWrites.set(`${sourceId}/${relPath}`, mtime);
	for (const cb of selfWriteListeners) cb(sourceId, relPath);
}

/** calls back when the app itself writes a file, which `onFsChanged` skips. citation cards use
 * it to reread their annotation note */
export function onSelfWrite(cb: (sourceId: string, relPath: string) => void): () => void {
	selfWriteListeners.add(cb);
	return () => selfWriteListeners.delete(cb);
}

function isSelfWrite(e: FsChanged): boolean {
	return e.changes.every(
		(c) =>
			c.is_dir || (c.mtime !== null && selfWrites.get(`${e.source_id}/${c.rel_path}`) === c.mtime)
	);
}

export function requestReconcile(id: string, scan = true): void {
	if (scan) reconcileScans.add(id);
	clearTimeout(reconcileTimers.get(id));
	reconcileTimers.set(
		id,
		setTimeout(() => {
			reconcileTimers.delete(id);
			if (reconcileScans.delete(id)) void reconcileSource(id);
			else void emit('source-reconciled', { source_id: id, skipped: 0, unreachable: false });
		}, RECONCILE_DEBOUNCE_MS)
	);
}

async function reconcileAll(): Promise<void> {
	for (const s of await listSources()) requestReconcile(s.id);
}

export async function startWatching(missingSources: Set<string>): Promise<UnlistenFn> {
	const unlistenFs = await listen<FsChanged>('fs-changed', (e) => {
		if (!isSelfWrite(e.payload)) requestReconcile(e.payload.source_id);
	});
	const unlistenLost = await listen<{ source_id: string }>('watch-lost', (e) =>
		requestReconcile(e.payload.source_id)
	);
	const unlistenReconciled = await listen<{ source_id: string; unreachable: boolean }>(
		'source-reconciled',
		(e) => {
			const { source_id, unreachable } = e.payload;
			if (unreachable) {
				missingSources.add(source_id);
			} else if (missingSources.delete(source_id)) {
				void rewatchSource(source_id);
			}
		}
	);

	let dwellTimer: ReturnType<typeof setTimeout> | undefined;
	const unlistenFocus = await getCurrentWindow().onFocusChanged((e) => {
		clearTimeout(dwellTimer);
		if (!e.payload) return;
		dwellTimer = setTimeout(() => void reconcileAll(), FOCUS_DWELL_MS);
	});

	await syncWatchers();
	for (const [id, reachable] of await checkSources()) {
		if (reachable) missingSources.delete(id);
		else missingSources.add(id);
	}

	return () => {
		unlistenFs();
		unlistenLost();
		unlistenReconciled();
		unlistenFocus();
		clearTimeout(dwellTimer);
		for (const timer of reconcileTimers.values()) clearTimeout(timer);
		reconcileTimers.clear();
		reconcileScans.clear();
	};
}

export function onFsChanged(cb: (e: FsChanged) => void): () => void {
	const unlisten = listen<FsChanged>('fs-changed', (e) => {
		if (!isSelfWrite(e.payload)) cb(e.payload);
	});
	return () => {
		unlisten.then((f) => f());
	};
}

export function onDocChanged(
	doc: { source: Pick<Source, 'id'>; relPath: string },
	cb: () => void
): () => void {
	return onFsChanged((e) => {
		if (e.source_id === doc.source.id && e.changes.some((c) => c.rel_path === doc.relPath)) cb();
	});
}

export function onSourceReconciled(
	cb: (sourceId: string, unreachable: boolean) => void
): () => void {
	const unlisten = listen<{ source_id: string; skipped: number; unreachable: boolean }>(
		'source-reconciled',
		(e) => cb(e.payload.source_id, e.payload.unreachable)
	);
	return () => {
		unlisten.then((f) => f());
	};
}
