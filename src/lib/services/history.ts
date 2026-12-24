import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import * as Automerge from '@automerge/automerge/slim';
import wasmUrl from '@automerge/automerge/automerge.wasm?url';

import { fromBase64, toBase64 } from '#lib/services/assets.js';
import { getAppInfo } from '#lib/models/Settings.svelte.js';
import { registerFlush } from '#lib/services/platform.js';

// region store
// ── Per-Doc Automerge Store ──────────────────────────────────────────────────────────

interface DocHistoryShape {
	text: string;
}

export interface DocRef {
	id: string;
	source: { id: string };
}

type Doc = Automerge.Doc<DocHistoryShape>;

interface HistoryEntry {
	sourceId: string;
	doc: Doc;
	chain: Promise<unknown>;
}

const entries = new Map<string, Promise<HistoryEntry>>();

let deviceActor: Promise<string> | null = null;

function ensureReady(): Promise<string> {
	if (!deviceActor) {
		deviceActor = Promise.all([Automerge.initializeWasm(wasmUrl), getAppInfo()])
			.then(([, info]) => actorOf(info.device_key))
			.catch((e) => {
				deviceActor = null;
				throw e;
			});
	}
	return deviceActor;
}

function actorOf(uuid: string): string {
	return uuid.replace(/-/g, '');
}

const GENESIS_ACTOR = '0'.repeat(32);

function legacyGenesisActor(docId: string): string {
	return actorOf(docId);
}

let rootGenesis: Uint8Array | null = null;

function genesis(actor: string): Uint8Array {
	if (actor === GENESIS_ACTOR && rootGenesis) return rootGenesis;
	const doc = Automerge.change(Automerge.init<DocHistoryShape>({ actor }), { time: 0 }, (d) => {
		d.text = '';
	});
	const bytes = Automerge.getLastLocalChange(doc)!;
	Automerge.free(doc);
	if (actor === GENESIS_ACTOR) rootGenesis = bytes;
	return bytes;
}

function loadChunks(ref: DocRef): Promise<string[]> {
	return invoke<string[]>('history_load', { sourceId: ref.source.id, docId: ref.id });
}

function loadChain(actor: string, root: string, chunks: string[]): [Doc, boolean] {
	let doc = Automerge.loadIncremental(Automerge.init<DocHistoryShape>({ actor }), genesis(root));
	const rootHeads = Automerge.getHeads(doc).join();
	[doc] = Automerge.applyChanges(doc, chunks.map(fromBase64));
	return [doc, chunks.length === 0 || Automerge.getHeads(doc).join() !== rootHeads];
}

function buildDoc(actor: string, docId: string, chunks: string[]): Doc {
	const [doc, attached] = loadChain(actor, GENESIS_ACTOR, chunks);
	if (attached) return doc;
	Automerge.free(doc);
	return loadChain(actor, legacyGenesisActor(docId), chunks)[0];
}

const retired: HistoryEntry[] = [];
let sweeping = false;

function retire(entry: HistoryEntry): void {
	retired.push(entry);
	if (sweeping) return;
	sweeping = true;
	setTimeout(sweep);
}

async function sweep(): Promise<void> {
	for (const entry of retired.splice(0)) {
		let chain: Promise<unknown>;
		do {
			chain = entry.chain;
			await chain;
		} while (chain !== entry.chain);
		Automerge.free(entry.doc);
	}
	sweeping = false;
	if (retired.length) {
		sweeping = true;
		setTimeout(sweep);
	}
}

async function openHistory(ref: DocRef): Promise<HistoryEntry> {
	const docId = ref.id;
	const sourceId = ref.source.id;
	const [actor, chunks] = await Promise.all([ensureReady(), loadChunks(ref)]);
	return { sourceId, doc: buildDoc(actor, docId, chunks), chain: Promise.resolve() };
}

function historyEntry(ref: DocRef): Promise<HistoryEntry> {
	let entry = entries.get(ref.id);
	if (!entry) {
		entry = openHistory(ref);
		entry.catch(() => entries.delete(ref.id));
		entries.set(ref.id, entry);
	}
	return entry;
}

async function historyDoc(ref: DocRef): Promise<Doc> {
	const entry = await historyEntry(ref);
	await entry.chain;
	return entry.doc;
}

const gens = new Map<string, number>();

export function historyGen(docId: string): number {
	return gens.get(docId) ?? 0;
}

const bodyFor = (shown: string, doc: Doc) => (shown === '\n' && doc.text === '' ? '' : shown);

export interface LiveBody {
	read(): string | null;
	write(text: string): void;
}

const liveBodies = new Map<string, Set<LiveBody>>();

export function registerLiveBody(docId: string, live: LiveBody): () => void {
	const set = liveBodies.get(docId) ?? new Set<LiveBody>();
	liveBodies.set(docId, set.add(live));
	return () => {
		set.delete(live);
		if (set.size === 0 && liveBodies.get(docId) === set) liveBodies.delete(docId);
	};
}

const appendListeners = new Set<(sourceId: string, docId: string) => void>();

export function onHistoryAppend(cb: (sourceId: string, docId: string) => void): () => void {
	appendListeners.add(cb);
	return () => appendListeners.delete(cb);
}

async function changeHash(bytes: Uint8Array): Promise<string> {
	const body = bytes.slice(8);
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
	const sound = bytes.length > 8 && digest.subarray(0, 4).every((b, i) => b === bytes[4 + i]);
	if (!sound) return Automerge.decodeChange(bytes).hash;
	return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

function appendChange(entry: HistoryEntry, docId: string, hash: string, bytes: Uint8Array) {
	return invoke<void>('history_append', {
		sourceId: entry.sourceId,
		docId,
		hash,
		data: toBase64(bytes)
	});
}

async function changeHistory(
	ref: DocRef,
	fn: Automerge.ChangeFn<DocHistoryShape>,
	gen?: number
): Promise<void> {
	const entry = await historyEntry(ref);
	const run = entry.chain.then(async () => {
		if (gen !== undefined && gen !== historyGen(ref.id)) return;
		const before = Automerge.getHeads(entry.doc).join();
		const next = Automerge.change(entry.doc, fn);
		const heads = Automerge.getHeads(next);
		if (heads.join() === before) return;
		const [hash] = heads;
		const data = toBase64(Automerge.getLastLocalChange(next)!);
		await invoke('history_append', { sourceId: entry.sourceId, docId: ref.id, hash, data });
		entry.doc = next;
		for (const cb of appendListeners) cb(entry.sourceId, ref.id);
	});
	entry.chain = run.catch(() => {});
	await run;
}

export interface BodyFile {
	read(): Promise<string | null>;
	write(text: string): Promise<void>;
	arrived?(mine: string, merged: string): Promise<void>;
}

const MAX_STEPS = 50;

function stepsTo(doc: Doc, from: string[], text: string): string[] {
	const patches = Automerge.diff(doc, from, Automerge.getHeads(doc));
	if (patches.length > MAX_STEPS) return [doc.text];
	const steps: string[] = [];
	for (const patch of patches) {
		const at = patch.path[1] as number;
		if (patch.action === 'splice') text = text.slice(0, at) + patch.value + text.slice(at);
		if (patch.action === 'del') text = text.slice(0, at) + text.slice(at + (patch.length ?? 1));
		steps.push(text);
	}
	return [...steps, doc.text];
}

export async function landHistory(
	ref: DocRef,
	at: string[] | null,
	remote: string[],
	file: BodyFile
): Promise<{ heads: string[]; inStep: boolean }> {
	const entry = await historyEntry(ref);
	const run = entry.chain.then(async () => {
		const arriving = await Promise.all(
			remote.map(fromBase64).map(async (bytes) => ({ hash: await changeHash(bytes), bytes }))
		);
		const onDisk = await file.read();
		const live = [...(liveBodies.get(ref.id) ?? [])];
		const shown = live.map((l) => l.read()).find((b) => b !== null);
		let doc = entry.doc;
		const body = shown == null ? onDisk : bodyFor(shown, doc);
		const appends: { hash: string; bytes: Uint8Array }[] = [];
		const stale =
			shown === undefined &&
			onDisk !== null &&
			!!at?.length &&
			Automerge.hasHeads(doc, at) &&
			Automerge.view(doc, at).text === onDisk;
		const differs = body !== null && body !== doc.text && !stale;
		const delivered =
			differs &&
			arriving.length > 0 &&
			Automerge.applyChanges(
				Automerge.clone(doc),
				arriving.map((a) => a.bytes)
			)[0].text === body;
		if (differs && !delivered) {
			doc = Automerge.change(doc, (d) => Automerge.updateText(d, ['text'], body));
			const bytes = Automerge.getLastLocalChange(doc)!;
			appends.push({ hash: Automerge.getHeads(doc)[0], bytes });
		}
		const base = Automerge.getHeads(doc);
		for (const { hash, bytes } of arriving) {
			if (Automerge.hasHeads(doc, [hash])) continue;
			appends.push({ hash, bytes });
			[doc] = Automerge.applyChanges(doc, [bytes]);
		}
		const merged = doc.text;
		const mine = delivered ? entry.doc.text : (body ?? '');
		const moved = body !== null && merged !== body;
		if (moved) gens.set(ref.id, historyGen(ref.id) + 1);
		if (moved && shown !== undefined) {
			for (const step of stepsTo(doc, base, body)) for (const l of live) l.write(step);
		}
		entry.doc = doc;
		try {
			if (arriving.length) await file.arrived?.(mine, merged);
			for (const { hash, bytes } of appends) await appendChange(entry, ref.id, hash, bytes);
			if (moved) await file.write(merged);
		} catch (e) {
			if (entries.get(ref.id)) entries.delete(ref.id);
			throw e;
		}
		return { heads: Automerge.getHeads(doc), inStep: moved || onDisk === merged };
	});
	entry.chain = run.catch(() => {});
	return run;
}

export type Place = [string, string];

const HIGH_SURROGATE = /[\uD800-\uDBFF]/;

function cursorAt(doc: Doc, at: number): string {
	return at <= 0 ? '' : Automerge.getCursor(doc, ['text'], at - 1, 'before');
}

function placeOf(doc: Doc, cursor: string): number | null {
	if (!cursor) return 0;
	try {
		const at = Automerge.getCursorPosition(doc, ['text'], cursor);
		return Math.min(doc.text.length, at + (HIGH_SURROGATE.test(doc.text[at] ?? '') ? 2 : 1));
	} catch {
		return null;
	}
}

export async function livePlace(
	ref: DocRef,
	text: string,
	[anchor, head]: [number, number]
): Promise<Place | null> {
	const doc = await historyDoc(ref);
	if (bodyFor(text, doc) !== doc.text) return null;
	return [cursorAt(doc, anchor), cursorAt(doc, head)];
}

export async function livePlaces(
	ref: DocRef,
	places: (Place | null)[]
): Promise<{ text: string; places: ([number, number] | null)[] }> {
	const doc = await historyDoc(ref);
	return {
		text: doc.text,
		places: places.map((place) => {
			const [anchor, head] = (place ?? []).map((cursor) => placeOf(doc, cursor));
			return anchor == null || head == null ? null : [anchor, head];
		})
	};
}

export async function dropUnpushed(ref: DocRef, pushed: string[], file: BodyFile): Promise<void> {
	const entry = await historyEntry(ref);
	const run = entry.chain.then(async () => {
		const known = pushed.filter((h) => Automerge.hasHeads(entry.doc, [h]));
		const hashes = Automerge.getChangesMetaSince(entry.doc, known)
			.filter((c) => c.actor !== GENESIS_ACTOR)
			.map((c) => c.hash);
		await invoke('history_drop', { sourceId: entry.sourceId, docId: ref.id, hashes });
		entry.doc = buildDoc(await ensureReady(), ref.id, await loadChunks(ref));
		const { text } = entry.doc;
		const live = liveBodies.get(ref.id);
		if (live) {
			gens.set(ref.id, historyGen(ref.id) + 1);
			for (const l of live) l.write(text);
		}
		await file.write(text);
	});
	entry.chain = run.catch(() => {});
	await run;
}

export interface UnpushedChange {
	hash: string;
	deps: string[];
	bytes: string;
}

// determine and return the history not yet syhnced
export async function unpushedHistory(
	ref: DocRef,
	pushed: string[]
): Promise<{ heads: string[]; changes: UnpushedChange[] }> {
	const doc = await historyDoc(ref);
	const known = pushed.filter((h) => Automerge.hasHeads(doc, [h]));
	const changes: UnpushedChange[] = [];
	const heads = Automerge.getHeads(doc);
	const meta = new Map(Automerge.getChangesMetaSince(doc, known).map((c) => [c.hash, c]));
	for (const bytes of Automerge.getChangesSince(doc, known)) {
		const { hash, deps, actor } =
			meta.get(await changeHash(bytes)) ?? Automerge.decodeChange(bytes);
		if (actor !== GENESIS_ACTOR) changes.push({ hash, deps, bytes: toBase64(bytes) });
	}
	return { heads, changes };
}

export async function releaseHistory(docId: string): Promise<void> {
	const entry = entries.get(docId);
	if (!entry || liveBodies.has(docId)) return;
	await settled(entry);
	if (liveBodies.has(docId) || entries.get(docId) !== entry) return;
	entries.delete(docId);
	entry.then(retire, () => {});
}

function settled(entry: Promise<HistoryEntry>): Promise<unknown> {
	return entry.then(
		(e) => e.chain,
		() => {}
	);
}

export async function flushHistory(): Promise<void> {
	await Promise.all([...entries.values()].map(settled));
}

registerFlush(flushHistory);

export async function removeHistory(ref: DocRef): Promise<void> {
	const entry = entries.get(ref.id);
	entries.delete(ref.id);
	if (entry) await settled(entry);
	await invoke('history_remove', { sourceId: ref.source.id, docId: ref.id });
	for (const cb of appendListeners) cb(ref.source.id, ref.id);
}

export async function copyHistory(from: DocRef, to: DocRef): Promise<void> {
	await settleHistory(from.id);
	const [actor, chunks] = await Promise.all([ensureReady(), loadChunks(from)]);
	const [doc, attached] = loadChain(actor, GENESIS_ACTOR, chunks);
	Automerge.free(doc);
	await invoke('history_copy', {
		sourceId: from.source.id,
		docId: from.id,
		newSourceId: to.source.id,
		newDocId: to.id
	});
	if (attached) return;
	const root = genesis(legacyGenesisActor(from.id));
	await invoke('history_append', {
		sourceId: to.source.id,
		docId: to.id,
		hash: await changeHash(root),
		data: toBase64(root)
	});
}

interface HistoryOrphan {
	doc_id: string;
	source_id: string;
	holder_source_id: string;
}

async function adoptHistory({ doc_id, source_id, holder_source_id }: HistoryOrphan): Promise<void> {
	const entry = entries.get(doc_id);
	entries.delete(doc_id);
	if (entry) await settled(entry);
	const [actor, foreign, own] = await Promise.all([
		ensureReady(),
		loadChunks({ id: doc_id, source: { id: source_id } }),
		loadChunks({ id: doc_id, source: { id: holder_source_id } })
	]);
	if (foreign.length === 0) return;
	let change: { hash: string; data: string } | null = null;
	if (own.length > 0) {
		const base = buildDoc(actor, doc_id, foreign);
		const text = buildDoc(actor, doc_id, own).text;
		const next = Automerge.change(base, (d) => Automerge.updateText(d, ['text'], text));
		const [hash] = Automerge.getHeads(next);
		if (hash !== Automerge.getHeads(base)[0]) {
			change = { hash, data: toBase64(Automerge.getLastLocalChange(next)!) };
		}
		await invoke('history_remove', { sourceId: holder_source_id, docId: doc_id });
	}
	await invoke('history_move', {
		sourceId: source_id,
		newSourceId: holder_source_id,
		docId: doc_id
	});
	if (change) {
		await invoke('history_append', { sourceId: holder_source_id, docId: doc_id, ...change });
	}
	for (const cb of appendListeners) cb(holder_source_id, doc_id);
}

void listen<HistoryOrphan>('history-orphan', (e) => {
	adoptHistory(e.payload).catch((err) => console.error('history adopt failed', err));
});

export async function historyText(ref: DocRef): Promise<string> {
	return (await historyDoc(ref)).text;
}

export async function lastHistoryText(ref: DocRef): Promise<string | null> {
	try {
		const last = (await historyCheckpoints(ref)).at(-1);
		const text = last ? await historyTextAt(ref, last) : '';
		return text.trim() ? text : null;
	} catch {
		return null;
	}
}

export async function settleHistory(docId: string): Promise<void> {
	const entry = entries.get(docId);
	if (entry) await settled(entry);
}

export async function afterHistory(ref: DocRef, fn: () => Promise<void>): Promise<void> {
	const entry = await historyEntry(ref);
	const run = entry.chain.then(fn);
	entry.chain = run.catch(() => {});
	await run;
}

export async function retargetHistory(docId: string, newSourceId: string): Promise<void> {
	const loaded = await entries.get(docId)?.catch(() => null);
	if (loaded) loaded.sourceId = newSourceId;
}

/**
 * Add change to history via Automerge `updateText`
 */
export function addChangeHistory(ref: DocRef, newBody: string, gen?: number): Promise<void> {
	return changeHistory(ref, (d) => Automerge.updateText(d, ['text'], newBody), gen);
}
// endregion
// region checkpoints
// ── Checkpoints ──────────────────────────────────────────────────────────────────────

export interface Checkpoint {
	heads: string[]; // like git heads, literally hash[], of the changes sorted under this checkpoint
	time: number;
}

// todo: reasonable groupings, but worth more testing
const CHECKPOINT_GAP_MS = 5_000;
const CHECKPOINT_MAX_SPAN_MS = 30_000;

function buildCheckpoints(docId: string, doc: Doc): Checkpoint[] {
	const roots = [GENESIS_ACTOR, legacyGenesisActor(docId)];
	const meta = Automerge.getChangesMetaSince(doc, []).filter((c) => !roots.includes(c.actor));
	const checkpoints: Checkpoint[] = [];
	let last: { hash: string; time: number } | null = null;
	let bucketStart = 0;
	for (const change of meta) {
		const time = change.time * 1000;
		if (
			last &&
			(time - last.time > CHECKPOINT_GAP_MS || time - bucketStart > CHECKPOINT_MAX_SPAN_MS)
		) {
			checkpoints.push({ heads: [last.hash], time: last.time });
			bucketStart = time;
		}
		if (!last) bucketStart = time;
		last = { hash: change.hash, time };
	}
	if (last) {
		checkpoints.push({ heads: [last.hash], time: last.time });
	}
	const present = Automerge.getHeads(doc);
	const tail = checkpoints[checkpoints.length - 1];
	if (!tail || tail.heads.join('\n') !== present.join('\n')) {
		checkpoints.push({ heads: present, time: last?.time ?? 0 });
	}
	return checkpoints;
}
// endregion
// region api
// ── READ API FOR UI-LIKE TYPES N STUFF ───────────────────────────────────────────────

/**
 * this is not data rich, basically just for highlighting changes in the UI
 */
export interface StateDelta {
	inserts: { from: number; to: number }[];
	removals: { at: number; text: string }[];
}

export async function historyCheckpoints(ref: DocRef): Promise<Checkpoint[]> {
	return buildCheckpoints(ref.id, await historyDoc(ref));
}

export async function historyTextAt(ref: DocRef, cp: Checkpoint): Promise<string> {
	const doc = await historyDoc(ref);
	return Automerge.view(doc, cp.heads).text;
}

export async function historyDelta(
	ref: DocRef,
	from: Checkpoint | 'present', // the present is a present
	to: Checkpoint
): Promise<StateDelta> {
	const doc = await historyDoc(ref);
	const fromHeads = from === 'present' ? Automerge.getHeads(doc) : from.heads;
	const patches = Automerge.diff(doc, fromHeads, to.heads).filter((p) => p.path[0] === 'text');

	const inserts: StateDelta['inserts'] = [];
	const removals: StateDelta['removals'] = [];
	let working = Automerge.view(doc, fromHeads).text;
	for (const patch of patches) {
		// sort operation types, {'splice', 'del'},
		// into `inserts` and `removals` for highlighting in editor UI
		if (patch.action === 'splice') {
			const at = patch.path[1] as number;
			working = working.slice(0, at) + patch.value + working.slice(at);
			inserts.push({ from: at, to: at + patch.value.length });
		} else if (patch.action === 'del') {
			const at = patch.path[1] as number;
			const len = patch.length ?? 1;
			removals.push({ at, text: working.slice(at, at + len) });
			working = working.slice(0, at) + working.slice(at + len);
		}
	}
	return { inserts, removals };
}
// endregion
