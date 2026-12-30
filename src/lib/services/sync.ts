/* -------------------------------- Intefaces ------------------------------- */

/** dates are ISO strings */
export interface Row {
	id: string;
	source_id: string;
	document_type: string;
	title: string;
	rel_path: string;
	tags: string[];
	properties: Record<string, unknown>;
	created_at: string | null;
	updated_at: string | null;
	accessed_at: string | null;
	deleted_at: string | null;
	purged_at: string | null;
}

/** what a doc's meta.json keeps under "sync" */
export interface SyncState {
	rev: number; // the server's row version this device last saw
	cursor: number; // seq of the newest change pulled
	pushed: string[]; // heads the server is known to have
	base: Row | null; // the row as the server last had it
}

export interface Change {
	hash: string;
	deps: string[];
	bytes: string; // base64
}

/** a folder that carries something, today a project config */
export interface FolderRow {
	id: string;
	source_id: string;
	rel_dir: string;
	config: Record<string, unknown> | null;
	deleted_at: string | null;
}

export interface FolderSync {
	rev: number;
	base: FolderRow | null;
}

export interface SyncStore {
	/** every doc of the source, with its row as it is now and its saved sync state */
	docs(): Promise<{ row: Row; sync: SyncState | null }[]>;
	/** the changes made after `pushed`, and the heads they lead to */
	unpushed(id: string, pushed: string[]): Promise<{ heads: string[]; changes: Change[] }>;
	/** make the local doc match this row, creating it if it isn't here yet */
	applyRow(row: Row): Promise<Row | void>;
	/** store changes from the server and bring the body up to date, returns the new heads */
	applyChanges(id: string, changes: string[]): Promise<string[]>;
	saveSync(id: string, sync: SyncState): Promise<void>;
	/** every folder row of the source, ones removed since the last sync included as deleted */
	folders(): Promise<{ row: FolderRow; sync: FolderSync | null }[]>;
	/** make the local folder match this row, replacing whatever else sits at its rel_dir */
	applyFolder(row: FolderRow): Promise<void>;
	leave(id: string): Promise<void>;
	saveFolders(state: Record<string, FolderSync>): Promise<void>;
}

export interface SyncResult {
	pulledRows: number;
	pulledChanges: number;
	pushedRows: number;
	pushedChanges: number;
	pushes: number;
	pulledFolders: number;
	pushedFolders: number;
	stuck: { id: string; error: string; why: Stuck }[];
}

export type Stuck = 'server' | 'large' | 'local' | 'denied';

class Rejected extends Error {}

/* --------------------------------- DB shit -------------------------------- */

const FIELDS = [
	'id',
	'source_id',
	'document_type',
	'title',
	'rel_path',
	'tags',
	'properties',
	'created_at',
	'updated_at',
	'accessed_at',
	'deleted_at',
	'purged_at'
] as const satisfies readonly (keyof Row)[];

// these move on every save or open, so on their own they never make a row worth pushing
const QUIET: readonly (keyof Row)[] = ['updated_at', 'accessed_at'];

function rowOf(server: Record<string, unknown>): Row {
	return Object.fromEntries(FIELDS.map((f) => [f, server[f] ?? null])) as unknown as Row;
}

export function equal(a: unknown, b: unknown): boolean {
	if ((a ?? null) === (b ?? null)) return true;
	if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const keys = Object.keys(a);
	if (keys.length !== Object.keys(b).length) return false;
	return keys.every((k) =>
		equal((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])
	);
}

function changed(row: Row, base: Row | null): boolean {
	return !base || FIELDS.some((f) => !QUIET.includes(f) && !equal(row[f], base[f]));
}

/**
 * the server's value wins for every field this device hasn't changed since its base.
 * properties merge key by key and tags one by one, so two people can touch different ones
 */
function merge(mine: Row, base: Row | null, theirs: Row): Row {
	const out: Record<string, unknown> = { ...mine };
	for (const f of FIELDS) {
		if (!base || equal(mine[f], base[f])) out[f] = theirs[f];
	}
	// every device stamps these itself, so they never match the base: the later one stands
	for (const f of QUIET) {
		if ((theirs[f] ?? '') > ((mine[f] as string | null) ?? '')) out[f] = theirs[f];
	}
	if (base && !theirs.purged_at) {
		out.properties = mergeProperties(mine.properties, base.properties, theirs.properties);
		const dropped = base.tags.filter((t) => !mine.tags.includes(t));
		const added = mine.tags.filter((t) => !base.tags.includes(t));
		out.tags = [...new Set([...theirs.tags, ...added])].filter((t) => !dropped.includes(t)).sort();
	}
	return out as unknown as Row;
}

type Keyed = Record<string, unknown>;

const nested = (v: unknown): v is Keyed | undefined =>
	v === undefined || (typeof v === 'object' && v !== null && !Array.isArray(v));

function mergeNested(mine: Keyed, base: Keyed, theirs: Keyed, depth: number): Keyed {
	const out = mergeKeys(mine, base, theirs);
	if (!depth) return out;
	for (const key of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
		const [m, b, t] = [mine[key], base[key], theirs[key]];
		if (!nested(m) || !nested(t)) continue;
		const merged = mergeNested(m ?? {}, (nested(b) && b) || {}, t ?? {}, depth - 1);
		if (Object.keys(merged).length) out[key] = merged;
		else delete out[key];
	}
	return out;
}

export function mergeProperties(mine: Keyed, base: Keyed, theirs: Keyed): Keyed {
	const { views: _, ...out } = mergeKeys(mine, base, theirs);
	const pick = (p: Keyed): Keyed => ('views' in p ? { views: p.views } : {});
	return { ...out, ...mergeNested(pick(mine), pick(base), pick(theirs), 2) };
}

export function mergeKeys(mine: Keyed, base: Keyed, theirs: Keyed): Keyed {
	const out: Keyed = {};
	for (const key of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
		const [m, b, t] = [mine[key], base[key], theirs[key]];
		if (isIdList(m) && isIdList(b) && isIdList(t)) {
			out[key] = mergeList(m, b, t);
			continue;
		}
		const from = equal(m, b) ? theirs : mine;
		if (key in from) out[key] = from[key];
	}
	return out;
}

type Item = { id: string };

function isIdList(value: unknown): value is Item[] {
	return Array.isArray(value) && value.every((v) => typeof v?.id === 'string');
}

/** a list of things with ids, like a project's fields: merged item by item, an edit beats a removal */
function mergeList(mine: Item[], base: Item[], theirs: Item[]): Item[] {
	const find = (list: Item[], id: string) => list.find((item) => item.id === id);
	const out: Item[] = [];
	const order = equal(
		mine.map((i) => i.id),
		base.map((i) => i.id)
	)
		? [theirs, mine]
		: [mine, theirs];
	for (const { id } of order.flat()) {
		if (find(out, id)) continue;
		const [m, b, t] = [find(mine, id), find(base, id), find(theirs, id)];
		if (m && t) out.push(equal(m, b) ? t : m);
		else if (m && (!b || !equal(m, b))) out.push(m);
		else if (t && (!b || !equal(t, b))) out.push(t);
	}
	return out;
}

const FOLDER_FIELDS = ['id', 'source_id', 'rel_dir', 'config', 'deleted_at'] as const;

function folderOf(server: Record<string, unknown>): FolderRow {
	return Object.fromEntries(FOLDER_FIELDS.map((f) => [f, server[f]])) as unknown as FolderRow;
}

/** like merge, and a config both sides have is merged key by key */
function mergeFolder(mine: FolderRow, base: FolderRow | null, theirs: FolderRow): FolderRow {
	if (!base) return theirs;
	const out = { ...mine };
	if (mine.rel_dir === base.rel_dir) out.rel_dir = theirs.rel_dir;
	if (mine.deleted_at === base.deleted_at) out.deleted_at = theirs.deleted_at;
	if (mine.config && base.config && theirs.config) {
		out.config = mergeKeys(mine.config, base.config, theirs.config);
	} else if (equal(mine.config, base.config)) {
		out.config = theirs.config;
	}
	return out;
}

function pathKey(path: string): string {
	return path.normalize('NFC').toLowerCase();
}

function nextName(row: Row): Row {
	const dot = row.rel_path.lastIndexOf('.');
	const ext = dot > row.rel_path.lastIndexOf('/') ? row.rel_path.slice(dot) : '';
	const stem = row.rel_path.slice(0, row.rel_path.length - ext.length);
	return { ...row, title: `${row.title} 2`, rel_path: `${stem} 2${ext}` };
}

/* ---------------------------------- Entry --------------------------------- */

const MAX_PUSHES = 5;
const BATCH_DOCS = 200;
const BATCH_BYTES = 4_000_000;
const REJECTIONS = [400, 413, 500];
const WORKERS = 8;

async function pool<T>(items: T[], size: number, run: (item: T) => Promise<void>): Promise<void> {
	const queue = [...items];
	const worker = async () => {
		for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
			try {
				await run(item);
			} catch (e) {
				queue.length = 0;
				throw e;
			}
		}
	};
	await Promise.all(Array.from({ length: Math.min(size, queue.length) }, worker));
}
const ASK_DOCS = 500; // docs named in one request for changes

/**
 * pull then push for one source. safe to run again at any point: everything it sends is
 * ignored by the server if it's already there, and sync state is saved doc by doc
 */
export async function syncSource(
	api: string,
	sourceId: string,
	store: SyncStore,
	fetcher: typeof fetch = fetch
): Promise<SyncResult> {
	async function call(method: string, path: string, body?: unknown) {
		const res = await fetcher(api + path, {
			method,
			headers: { 'content-type': 'application/json' },
			...(body === undefined ? {} : { body: JSON.stringify(body) })
		});
		if (!res.ok) {
			const message = `${method} ${path} failed with ${res.status}`;
			throw REJECTIONS.includes(res.status) ? new Rejected(message) : new Error(message);
		}
		return res.json();
	}

	const result: SyncResult = {
		pulledRows: 0,
		pulledChanges: 0,
		pushedRows: 0,
		pushedChanges: 0,
		pushes: 0,
		pulledFolders: 0,
		pushedFolders: 0,
		stuck: []
	};
	const docs = new Map((await store.docs()).map((d) => [d.row.id, d]));
	const stale = new Set<string>(); // docs whose sync state needs saving
	const stuck = new Set<string>();

	// one doc that can't be read, written or merged sits this round out, the rest carry on
	const alone = async (id: string, work: () => Promise<void>) => {
		if (stuck.has(id)) return;
		try {
			await work();
		} catch (e) {
			stuck.add(id);
			result.stuck.push({ id, error: e instanceof Error ? e.message : String(e), why: 'local' });
		}
	};

	const deny = (id: string) => {
		if (stuck.has(id)) return;
		stuck.add(id);
		result.stuck.push({ id, error: 'not allowed to change this note', why: 'denied' });
	};

	const keys = new Map<string, string>();
	const keyOf = (path: string) => {
		let key = keys.get(path);
		if (key === undefined) keys.set(path, (key = pathKey(path)));
		return key;
	};

	// moves a local doc out of the way when another doc is about to take its path
	const vacate = async (path: string, forId: string) => {
		const at = (d: { row: Row }, p: string) =>
			!d.row.deleted_at && keyOf(d.row.rel_path) === keyOf(p);
		const taken = (p: string, by: string) =>
			[...docs.values()].some((d) => d.row.id !== by && at(d, p));
		const holder = [...docs.values()].find((d) => d.row.id !== forId && at(d, path));
		if (!holder) return;
		do holder.row = nextName(holder.row);
		while (taken(holder.row.rel_path, holder.row.id) || at(holder, path));
		await store.applyRow(holder.row);
	};

	const take = async (id: string, row: Row, server: Record<string, unknown>) => {
		const doc = docs.get(id);
		const base = doc?.sync?.base ?? null;
		const merged = doc ? merge(row, base, rowOf(server)) : rowOf(server);
		if (merged.purged_at) merged.deleted_at ??= merged.purged_at;
		if (doc && merged.deleted_at && !merged.purged_at) {
			const mine = !!row.deleted_at && !base?.deleted_at;
			const touched =
				changed(row, base) || (await store.unpushed(id, doc.sync?.pushed ?? [])).changes.length > 0;
			if (mine ? !server.deleted_at : !row.deleted_at && touched) merged.deleted_at = null;
		}
		if (!merged.deleted_at) await vacate(merged.rel_path, id);
		const landed = !doc || !equal(merged, row) ? await store.applyRow(merged) : null;
		const sync = doc?.sync ?? { rev: 0, cursor: 0, pushed: [], base: null };
		docs.set(id, {
			row: landed || merged,
			sync: { ...sync, rev: server.rev as number, base: rowOf(server) }
		});
		stale.add(id);
	};

	const putBack = async (id: string, row: Row, rev: number) => {
		const doc = docs.get(id)!;
		if (doc.row.purged_at) {
			await store.leave(id);
			docs.delete(id);
			stale.delete(id);
			return;
		}
		if (!row.deleted_at) await vacate(row.rel_path, id);
		await store.applyRow(row);
		doc.row = row;
		doc.sync = { ...(doc.sync ?? { cursor: 0, pushed: [] }), rev, base: row };
		stale.add(id);
	};

	// rows
	const listing: {
		documents: Record<string, unknown>[];
		folders: Record<string, unknown>[];
		roles?: Record<string, 'viewer' | 'editor'>;
	} = await call('GET', `/sources/${sourceId}/documents`);
	const { roles } = listing;
	const since: Record<string, number> = {};
	for (const server of listing.documents) {
		const id = server.id as string;
		const doc = docs.get(id);
		if (!doc && server.deleted_at) continue;
		await alone(id, async () => {
			if (!doc || (server.rev as number) > (doc.sync?.rev ?? 0)) {
				await take(id, doc?.row ?? rowOf(server), server);
				result.pulledRows += 1;
			}
			const now = docs.get(id)!;
			const cursor = now.sync!.cursor;
			if ((server.seq as number) <= cursor || now.row.purged_at) return;
			if (now.row.deleted_at && !now.sync!.base?.deleted_at && !server.deleted_at) {
				now.row = { ...now.row, deleted_at: null };
				await store.applyRow(now.row);
			}
			since[id] = cursor;
		});
	}

	if (roles) {
		for (const [id, doc] of [...docs]) {
			if (!doc.sync?.base || id in roles) continue;
			await alone(id, async () => {
				if (!doc.row.deleted_at && (await store.unpushed(id, doc.sync!.pushed)).changes.length)
					return deny(id);
				await store.leave(id);
				docs.delete(id);
				stale.delete(id);
			});
		}
	}

	// changes
	while (Object.keys(since).length) {
		const asked = Object.fromEntries(Object.entries(since).slice(0, ASK_DOCS));
		const page: {
			changes: { doc_id: string; seq: number; hash: string; bytes: string }[];
			more: boolean;
		} = await call('POST', '/changes', { since: asked });
		const byDoc = new Map<string, typeof page.changes>();
		for (const c of page.changes) byDoc.set(c.doc_id, [...(byDoc.get(c.doc_id) ?? []), c]);
		await pool([...byDoc], WORKERS, async ([id, list]) => {
			await alone(id, () => pulled(id, list));
			if (stuck.has(id)) delete since[id];
		});
		result.pulledChanges += page.changes.length;
		if (!page.more) for (const id of Object.keys(asked)) delete since[id];
	}
	async function pulled(id: string, list: { seq: number; hash: string; bytes: string }[]) {
		const sync = docs.get(id)!.sync!;
		const heads = await store.applyChanges(
			id,
			list.map((c) => c.bytes)
		);
		sync.cursor = Math.max(sync.cursor, ...list.map((c) => c.seq));
		// the server has what it had plus what it just sent. applying can record a local edit
		// too, so the new heads only count as pushed when nothing of ours is left over
		const known = [...new Set([...sync.pushed, ...list.map((c) => c.hash)])];
		const pending = await store.unpushed(id, known);
		sync.pushed = pending.changes.length ? known : heads;
		since[id] = sync.cursor;
		await store.saveSync(id, sync);
		stale.delete(id);
	}

	// folders
	const folders = new Map((await store.folders()).map((f) => [f.row.id, f]));
	let foldersStale = false;
	const takeFolder = async (server: Record<string, unknown>) => {
		const theirs = folderOf(server);
		const mine = folders.get(theirs.id);
		const merged = mine ? mergeFolder(mine.row, mine.sync?.base ?? null, theirs) : theirs;
		// one folder holds one row. whatever else sat there loses, and shows up as removed next round
		for (const other of folders.values()) {
			const clash = !merged.deleted_at && !other.row.deleted_at && other.row.id !== merged.id;
			if (clash && other.row.rel_dir === merged.rel_dir) folders.delete(other.row.id);
		}
		if (!mine || !equal(merged, mine.row)) await store.applyFolder(merged);
		folders.set(theirs.id, { row: merged, sync: { rev: server.rev as number, base: theirs } });
		foldersStale = true;
	};
	for (const server of listing.folders) {
		const mine = folders.get(server.id as string);
		if (!mine && server.deleted_at) continue;
		if (mine && (server.rev as number) <= (mine.sync?.rev ?? 0)) continue;
		await takeFolder(server);
		result.pulledFolders += 1;
	}

	type Unit = { id: string; row: Row | null; heads: string[]; changes: Change[]; size: number };
	interface Conflict {
		id: string;
		reason: 'rev' | 'path' | 'denied';
		current?: Record<string, unknown>;
	}
	interface Pushed {
		documents: { id: string; rev: number }[];
		conflicts: Conflict[];
		unknown: string[];
		denied: string[];
		cursors: { id: string; before: number; after: number }[];
		folders: { id: string; rev: number }[];
		folder_conflicts: Conflict[];
	}
	const send = async (units: Unit[], folderRows: FolderRow[]): Promise<boolean> => {
		let res: Pushed;
		try {
			res = await call('POST', '/push', {
				documents: units.flatMap((u) =>
					u.row ? [{ ...u.row, rev: docs.get(u.id)!.sync?.rev ?? 0 }] : []
				),
				changes: units.flatMap((u) => u.changes.map((c) => ({ ...c, doc_id: u.id }))),
				folders: folderRows.map((row) => ({ ...row, rev: folders.get(row.id)!.sync?.rev ?? 0 }))
			});
		} catch (e) {
			if (!(e instanceof Rejected) || folderRows.length) throw e;
			if (units.length > 1) {
				let turnedDown = false;
				for (const unit of units) turnedDown = (await send([unit], [])) || turnedDown;
				return turnedDown;
			}
			stuck.add(units[0].id);
			const why = e.message.endsWith(' 413') ? 'large' : 'server';
			result.stuck.push({ id: units[0].id, error: e.message, why });
			return false;
		}

		for (const { id, rev } of res.documents) {
			const doc = docs.get(id)!;
			const sync = doc.sync ?? { rev: 0, cursor: 0, pushed: [], base: null };
			doc.sync = { ...sync, rev, base: { ...doc.row } };
			result.pushedRows += 1;
			stale.add(id);
		}
		for (const { id, heads, changes } of units) {
			const doc = docs.get(id)!;
			if (res.denied.includes(id)) deny(id);
			if (!changes.length || res.unknown.includes(id) || !doc.sync || stuck.has(id)) continue;
			doc.sync.pushed = heads;
			result.pushedChanges += changes.length;
			stale.add(id);
		}
		// nothing from anyone else sat between our cursor and what we just sent
		for (const { id, before, after } of res.cursors) {
			const sync = docs.get(id)?.sync;
			if (!sync || before > sync.cursor) continue;
			sync.cursor = after;
			stale.add(id);
		}

		for (const conflict of res.conflicts) {
			const doc = docs.get(conflict.id)!;
			await alone(conflict.id, async () => {
				if (conflict.reason === 'rev' && conflict.current) {
					await take(conflict.id, doc.row, conflict.current);
				} else if (conflict.reason === 'denied') {
					const { current } = conflict;
					if (current) await putBack(conflict.id, rowOf(current), current.rev as number);
					else deny(conflict.id);
				} else {
					doc.row = nextName(doc.row);
					await store.applyRow(doc.row);
				}
			});
		}
		for (const { id, rev } of res.folders) {
			const folder = folders.get(id)!;
			folder.sync = { rev, base: { ...folder.row } };
			result.pushedFolders += 1;
			foldersStale = true;
		}
		for (const conflict of res.folder_conflicts) {
			if (conflict.reason === 'denied' && conflict.current) {
				const row = folderOf(conflict.current);
				await store.applyFolder(row);
				folders.set(row.id, { row, sync: { rev: conflict.current.rev as number, base: row } });
				foldersStale = true;
			} else if (conflict.reason === 'rev' && conflict.current) await takeFolder(conflict.current);
			// another row holds that folder and this device hasn't seen it yet, the next pull settles it
			else folders.delete(conflict.id);
		}
		return res.conflicts.length > 0 || res.folder_conflicts.length > 0;
	};

	// push, again while the server turns rows down
	for (;;) {
		const units: Unit[] = [];
		await pool([...docs.values()], WORKERS, ({ row, sync }) =>
			alone(row.id, async () => {
				const dirty = changed(row, sync?.base ?? null);
				const pending = await store.unpushed(row.id, sync?.pushed ?? []);
				if (!dirty && !pending.changes.length) return;
				if (roles && sync?.base && roles[row.id] !== 'editor') {
					if (dirty) await putBack(row.id, sync.base, sync.rev);
					if (pending.changes.length) deny(row.id);
					return;
				}
				const size = pending.changes.reduce((sum, c) => sum + c.bytes.length, 0);
				units.push({ id: row.id, row: dirty ? row : null, ...pending, size });
			})
		);
		const folderRows = [...folders.values()]
			.filter((f) => !equal(f.row, f.sync?.base ?? null) && !(f.row.deleted_at && !f.sync))
			.map((f) => f.row);
		if (!units.length && !folderRows.length) break;
		if (result.pushes >= MAX_PUSHES) throw new Error('push did not settle');
		result.pushes += 1;

		let turnedDown = folderRows.length > 0 && (await send([], folderRows));
		let batch: Unit[] = [];
		let bytes = 0;
		for (const unit of units) {
			if (batch.length && (batch.length >= BATCH_DOCS || bytes + unit.size > BATCH_BYTES)) {
				turnedDown = (await send(batch, [])) || turnedDown;
				batch = [];
				bytes = 0;
			}
			batch.push(unit);
			bytes += unit.size;
		}
		if (batch.length) turnedDown = (await send(batch, [])) || turnedDown;
		if (!turnedDown) break;
	}

	if (foldersStale) {
		await store.saveFolders(
			Object.fromEntries([...folders.values()].flatMap((f) => (f.sync ? [[f.row.id, f.sync]] : [])))
		);
	}

	await pool([...stale], WORKERS, (id) => alone(id, () => store.saveSync(id, docs.get(id)!.sync!)));
	return result;
}
