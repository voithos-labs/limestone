import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import * as Automerge from '@automerge/automerge/slim';
import wasmUrl from '@automerge/automerge/automerge.wasm?url';

import { fromBase64, toBase64 } from '#lib/services/assets.js';
import { getAppInfo } from '#lib/models/Settings.svelte.js';
import { registerFlush } from '#lib/services/platform.js';
import { myself, personOf, readPerson, type PersonRef } from '#lib/views/people.js';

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
	owed: { hash: string; bytes: Uint8Array }[]; // changes in the doc but not on disk yet
	behind?: string; // what the note's file said when writing what arrived to it failed
	chain: Promise<unknown>;
}

const entries = new Map<string, Promise<HistoryEntry>>();

type Writer = { author: string } | { actor: string; author?: undefined };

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

const toHex = (bytes: Uint8Array) =>
	Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

async function writer(): Promise<Writer> {
	const actor = await ensureReady();
	const me = myself();
	if (!me) return { actor };
	return { author: toHex(new TextEncoder().encode(me.name ? personOf(me).stored : `<${me.id}>`)) };
}

function nameOf(author: string): string {
	const bytes = author.match(/../g)!.map((b) => parseInt(b, 16));
	return new TextDecoder().decode(new Uint8Array(bytes));
}

async function ownDoc(entry: HistoryEntry): Promise<Doc> {
	const me = await writer();
	const held = entry.doc;
	if ((Automerge.getAuthor(held) ?? undefined) !== me.author) {
		entry.doc = Automerge.clone(held, me);
		setTimeout(() => Automerge.free(held));
	}
	return entry.doc;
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

interface Chunk {
	name: string;
	bytes: Uint8Array;
}

async function loadChunks(ref: DocRef): Promise<Chunk[]> {
	const held = await invoke<[string, string][]>('history_load', {
		sourceId: ref.source.id,
		docId: ref.id
	});
	return held.map(([name, data]) => ({ name, bytes: fromBase64(data) }));
}

const DOCUMENT_CHUNK = 0;

const isPack = ({ bytes }: Chunk) => bytes[8] === DOCUMENT_CHUNK;

function changesIn(chunk: Chunk): Uint8Array[] {
	const { bytes } = chunk;
	if (!isPack(chunk)) return [bytes];
	const packed = Automerge.load(bytes);
	const changes = Automerge.getAllChanges(packed);
	Automerge.free(packed);
	return changes;
}

const PACK_AT = 50;

async function pack(ref: DocRef, doc: Doc, chunks: Chunk[]): Promise<void> {
	const bytes = Automerge.save(doc);
	await invoke('history_pack', {
		sourceId: ref.source.id,
		docId: ref.id,
		hash: toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))),
		data: toBase64(bytes),
		replaces: chunks.map((c) => c.name)
	});
}

function packable(doc: Doc): boolean {
	const root = Automerge.decodeChange(genesis(GENESIS_ACTOR)).hash;
	return Automerge.hasHeads(doc, [root]) && !Automerge.getMissingDeps(doc, []).length;
}

function loadChain(me: Writer, root: string, chunks: Chunk[]): [Doc, boolean] {
	let doc = Automerge.loadIncremental(Automerge.init<DocHistoryShape>(me), genesis(root));
	const rootHeads = Automerge.getHeads(doc).join();
	[doc] = Automerge.applyChanges(doc, chunks.flatMap(changesIn));
	const whole = !Automerge.getMissingDeps(doc, []).length;
	return [doc, whole || Automerge.getHeads(doc).join() !== rootHeads];
}

function buildDoc(me: Writer, docId: string, chunks: Chunk[]): Doc {
	const base = chunks.find(isPack);
	if (base) {
		const rest = chunks.filter((c) => c !== base).flatMap(changesIn);
		return Automerge.applyChanges(Automerge.load<DocHistoryShape>(base.bytes, me), rest)[0];
	}
	const [doc, attached] = loadChain(me, GENESIS_ACTOR, chunks);
	if (attached) return doc;
	Automerge.free(doc);
	return loadChain(me, legacyGenesisActor(docId), chunks)[0];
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
	const [me, chunks] = await Promise.all([writer(), loadChunks(ref)]);
	const doc = buildDoc(me, docId, chunks);
	const chain =
		chunks.length > PACK_AT && packable(doc)
			? pack(ref, doc, chunks).catch((e) => console.error('history pack failed', e))
			: Promise.resolve();
	return { sourceId, doc, owed: [], chain };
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
	had: string[]; // the texts it was given or saved, newest last
	heads?: string[]; // where the history last had one of those, the rest was typed on top
}

const liveBodies = new Map<string, Set<LiveBody>>();

function liveIn(docId: string, doc: Doc): LiveBody[] {
	const live = [...(liveBodies.get(docId) ?? [])];
	for (const l of live) {
		const at = l.had.findLastIndex((text) => bodyFor(text, doc) === doc.text);
		if (at >= 0) l.heads = Automerge.getHeads(doc);
		else if (l.heads && !Automerge.hasHeads(doc, l.heads)) l.heads = undefined;
		l.had.splice(0, at >= 0 ? at : l.had.length - 8);
	}
	return live;
}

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
	return toHex(digest);
}

// one that fails stays owed, and goes with whatever is written next
async function appendOwed(entry: HistoryEntry, docId: string): Promise<void> {
	while (entry.owed.length) {
		const [{ hash, bytes }] = entry.owed;
		const data = toBase64(bytes);
		await invoke('history_append', { sourceId: entry.sourceId, docId, hash, data });
		entry.owed.shift();
	}
}

/** whether this is an old file, one that couldn't be given what arrived */
export async function isBehind(ref: DocRef, body: string): Promise<boolean> {
	const opened = await Promise.race([entries.get(ref.id), null]).catch(() => null);
	return opened?.behind === body;
}

/**
 * Add change to history via Automerge `updateText`
 */
export async function addChangeHistory(ref: DocRef, newBody: string, gen?: number): Promise<void> {
	const entry = await historyEntry(ref);
	const run = entry.chain.then(async () => {
		liveIn(ref.id, entry.doc);
		if (gen !== undefined && gen !== historyGen(ref.id)) return;
		if (newBody === entry.behind) return;
		entry.behind = undefined;
		const before = Automerge.getHeads(entry.doc).join();
		const next = Automerge.change(await ownDoc(entry), (d) =>
			Automerge.updateText(d, ['text'], newBody)
		);
		const heads = Automerge.getHeads(next);
		if (heads.join() === before) return;
		entry.doc = next;
		entry.owed.push({ hash: heads[0], bytes: Automerge.getLastLocalChange(next)! });
		await appendOwed(entry, ref.id);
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
		let doc = await ownDoc(entry);
		const open = liveIn(ref.id, doc).flatMap((l) => {
			const shown = l.read();
			if (shown === null) return [];
			// a blank note reads as a line break, which nobody typed
			const then = shown === '\n' && l.heads ? Automerge.view(doc, l.heads) : doc;
			return [{ l, text: bodyFor(shown, then), at: l.heads }];
		});
		const stale =
			!open.length &&
			onDisk !== null &&
			(onDisk === entry.behind ||
				(!!at?.length && Automerge.hasHeads(doc, at) && Automerge.view(doc, at).text === onDisk));
		const now = Automerge.getHeads(doc);
		const bodies = open.length ? open : onDisk === null || stale ? [] : [{ text: onDisk, at: now }];
		const known = [{ text: doc.text, at: now }];
		if (arriving.length && bodies.some((body) => body.text !== doc.text)) {
			const bytes = arriving.map((a) => a.bytes);
			const [after] = Automerge.applyChanges(Automerge.clone(doc), bytes);
			known.push({ text: after.text, at: Automerge.getHeads(after) });
		}
		// one the history can't place goes in whole, so before what's typed in the others
		for (const body of bodies.sort((a, b) => Number(!!a.at) - Number(!!b.at))) {
			const { text, at = Automerge.getHeads(doc) } = body;
			const same = known.find((k) => k.text === text);
			body.at = same?.at ?? at;
			if (same) continue;
			const type = (d: DocHistoryShape) => Automerge.updateText(d, ['text'], text);
			const { newDoc, newHeads } = Automerge.changeAt(doc, at, type);
			if (!newHeads) continue;
			for (const bytes of Automerge.getChangesSince(newDoc, Automerge.getHeads(doc)))
				entry.owed.push({ hash: newHeads[0], bytes });
			doc = newDoc;
			body.at = newHeads;
			known.push({ text: doc.text, at: Automerge.getHeads(doc) });
		}
		const mine = bodies.length ? doc.text : (onDisk ?? '');
		for (const { hash, bytes } of arriving) {
			if (Automerge.hasHeads(doc, [hash])) continue;
			entry.owed.push({ hash, bytes });
			[doc] = Automerge.applyChanges(doc, [bytes]);
		}
		const merged = doc.text;
		const owesFile = entry.behind !== undefined;
		const moved = open.length
			? owesFile || open.some(({ text }) => text !== merged)
			: onDisk !== null && (owesFile || onDisk !== merged);
		if (moved || entry.owed.length) gens.set(ref.id, historyGen(ref.id) + 1);
		for (const { l, text, at } of open) {
			l.heads = Automerge.getHeads(doc);
			if (moved) for (const step of stepsTo(doc, at!, text)) l.write(step);
		}
		entry.doc = doc;
		if (moved && onDisk !== null) entry.behind = onDisk;
		if (arriving.length) await file.arrived?.(mine, merged);
		if (moved) {
			await file.write(merged);
			entry.behind = undefined;
		}
		// quickly tested this, writing to the .md file first is better
		// this is because it takes around the same amount of time as a single
		// change event write (each change is a binary file), so if you lose
		// connection OR have a slow disk and the changes build up, the write to .md
		// has to wait for X changes all to write in sequence, wheras this way around
		// even if the process is interrupted, if it's saved to the .md file the history
		// will self-repair on restart of limestone
		await appendOwed(entry, ref.id);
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
		const dropped = new Set(
			Automerge.getChangesMetaSince(entry.doc, known)
				.filter((c) => c.actor !== GENESIS_ACTOR)
				.map((c) => c.hash)
		);
		const kept = Automerge.getAllChanges(entry.doc).filter(
			(bytes) => !dropped.has(Automerge.decodeChange(bytes).hash)
		);
		const [doc] = Automerge.applyChanges(Automerge.init<DocHistoryShape>(await writer()), kept);
		await pack(ref, doc, await loadChunks(ref));
		entry.doc = doc;
		entry.owed = [];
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
	await afterHistory(ref, async () => appendOwed(await historyEntry(ref), ref.id));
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
	const [me, chunks] = await Promise.all([writer(), loadChunks(from)]);
	const [doc, attached] = loadChain(me, GENESIS_ACTOR, chunks);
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
	const [me, foreign, own] = await Promise.all([
		writer(),
		loadChunks({ id: doc_id, source: { id: source_id } }),
		loadChunks({ id: doc_id, source: { id: holder_source_id } })
	]);
	if (foreign.length === 0) return;
	let change: { hash: string; data: string } | null = null;
	if (own.length > 0) {
		const base = buildDoc(me, doc_id, foreign);
		const text = buildDoc(me, doc_id, own).text;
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

// endregion
// region checkpoints
// ── Checkpoints ──────────────────────────────────────────────────────────────────────

export interface Checkpoint {
	heads: string[]; // like git heads, literally hash[], of the changes sorted under this checkpoint
	time: number;
	by: PersonRef[];
}

const STEP_PAUSE = 120;
const STEP_LEAST_PAUSE = 4;
const STEP_SPAN = 600;
const STEP_SIZE = 700;
const STEP_CRUMB = 25;
const BIG_CUT = 40;

interface Line {
	hash: string;
	deps: string[];
	actor: string;
	time: number;
	op: number;
	add: number;
	cut: number[];
}

function inOrder(doc: Doc): Line[] {
	const sizes = new Map<string, Pick<Line, 'add' | 'cut'>>();
	for (const bytes of Automerge.getAllChanges(doc)) {
		const { hash, ops } = Automerge.decodeChange(bytes);
		let add = 0;
		const cut: number[] = [];
		for (const op of ops as { action: string; elemId?: string; insert?: boolean; values?: [] }[]) {
			if (op.action === 'del' && op.elemId) cut.push(parseInt(op.elemId));
			else if (op.insert) add += op.values?.length ?? 1;
		}
		sizes.set(hash, { add, cut });
	}
	const times = new Map<string, number>();
	return Automerge.getChangesMetaSince(doc, [])
		.map(({ hash, deps, actor, time, startOp }) => {
			const after = Math.max(time, ...deps.map((d) => times.get(d) ?? 0));
			times.set(hash, after);
			return { hash, deps, actor, time: after, op: startOp, ...sizes.get(hash)! };
		})
		.sort((a, b) => a.time - b.time);
}

function deletions(line: Line[]): Map<Line, number[]> {
	const runs = new Map<string, number[]>();
	const starts = new Map<Line, number[]>();
	for (const change of line) {
		const { actor, add, cut } = change;
		if (cut.length <= add && cut.length < BIG_CUT) {
			runs.delete(actor);
			continue;
		}
		const run = runs.get(actor);
		if (run) run.push(...cut);
		else {
			runs.set(actor, [...cut]);
			starts.set(change, runs.get(actor)!);
		}
	}
	return starts;
}

function writersOf(doc: Doc, device: string): Map<string, PersonRef | undefined> {
	const me = myself();
	const people = new Map<string, PersonRef>();
	const writers = new Map<string, PersonRef | undefined>();
	for (const { actor, author } of Automerge.getChangesMetaSince(doc, [])) {
		if (writers.has(actor)) continue;
		const mine = actor === device && me ? personOf(me) : null;
		const ref = author ? readPerson(nameOf(author)) : mine;
		if (ref && !people.has(ref.key)) people.set(ref.key, ref);
		writers.set(actor, ref ? people.get(ref.key) : undefined);
	}
	return writers;
}

interface Step {
	from: number;
	to: number;
	op: number;
	size: number;
	actors: Set<string>;
	cut: boolean;
	heads: string[];
}

function belongs(step: Step, { actor, time }: Line): boolean {
	const full = Math.max((step.to - step.from) / STEP_SPAN, step.size / STEP_SIZE);
	const pause = Math.max(STEP_LEAST_PAUSE, STEP_PAUSE * (1 - full));
	return time - step.to <= (step.actors.has(actor) ? pause : pause / 5);
}

function isCrumb(step: Step, before: Step): boolean {
	return (
		!step.cut &&
		step.size < STEP_CRUMB &&
		step.from - before.to < STEP_PAUSE &&
		[...step.actors].every((a) => before.actors.has(a))
	);
}

function buildCheckpoints(docId: string, doc: Doc, device: string): Checkpoint[] {
	const roots = [GENESIS_ACTOR, legacyGenesisActor(docId)];
	const line = inOrder(doc);
	const gone = deletions(line);
	const heads = new Set<string>();
	const steps: Step[] = [];
	for (const change of line) {
		const { hash, deps, actor, time, op, add, cut } = change;
		for (const dep of deps) heads.delete(dep);
		heads.add(hash);
		if (roots.includes(actor)) continue;
		let step = steps[steps.length - 1];
		const cuts = !!step && (gone.get(change)?.filter((op) => op >= step.op).length ?? 0) >= BIG_CUT;
		if (!step || cuts || !belongs(step, change)) {
			step = { from: time, to: time, op, size: 0, actors: new Set(), cut: cuts, heads: [] };
			steps.push(step);
		}
		step.to = time;
		step.size += add + cut.length;
		step.actors.add(actor);
		step.heads = [...heads];
	}
	const kept: Step[] = [];
	for (const step of steps) {
		const before = kept[kept.length - 1];
		if (before && isCrumb(step, before)) Object.assign(before, { to: step.to, heads: step.heads });
		else kept.push(step);
	}
	if (!kept.length) return [{ heads: Automerge.getHeads(doc), time: 0, by: [] }];
	const writers = writersOf(doc, device);
	return kept.map(({ heads, to, actors }) => ({
		heads,
		time: to * 1000,
		by: [...new Set([...actors].flatMap((a) => writers.get(a) ?? []))]
	}));
}
// endregion
// region api
// ── READ API FOR UI-LIKE TYPES N STUFF ───────────────────────────────────────────────

/**
 * this is not data rich, basically just for highlighting changes in the UI
 */
export interface StateDelta {
	inserts: { from: number; to: number; by?: PersonRef }[];
	removals: { at: number; text: string; lines?: boolean; by?: PersonRef }[];
}

export async function historyCheckpoints(ref: DocRef): Promise<Checkpoint[]> {
	return buildCheckpoints(ref.id, await historyDoc(ref), await ensureReady());
}

export async function historyTextAt(ref: DocRef, cp: Checkpoint): Promise<string> {
	const doc = await historyDoc(ref);
	return Automerge.view(doc, cp.heads).text;
}

export async function historyDelta(
	ref: DocRef,
	from: Checkpoint | 'present' | null, // the present is a present
	to: Checkpoint
): Promise<StateDelta> {
	const doc = await historyDoc(ref);
	if (!from) {
		const all = [{ from: 0, to: Automerge.view(doc, to.heads).text.length }];
		return { inserts: credited(doc, to, all, await ensureReady()), removals: [] };
	}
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
	return { inserts: credited(doc, to, inserts, await ensureReady()), removals };
}

function credited(
	doc: Doc,
	to: Checkpoint,
	inserts: StateDelta['inserts'],
	device: string
): StateDelta['inserts'] {
	const writers = writersOf(doc, device);
	const then = Automerge.clone(Automerge.view(doc, to.heads));
	const out: StateDelta['inserts'] = [];
	const credit = (from: number, end: number) => {
		const [first, actor] = Automerge.getCursor(then, ['text'], from).split('@');
		const [last, other] = Automerge.getCursor(then, ['text'], end - 1).split('@');
		if (actor !== other || Number(last) - Number(first) !== end - 1 - from) {
			const mid = (from + end) >> 1;
			credit(from, mid);
			credit(mid, end);
			return;
		}
		const by = writers.get(actor);
		const before = out[out.length - 1];
		if (before && before.to === from && before.by === by) before.to = end;
		else out.push({ from, to: end, by });
	};
	for (const { from, to: end } of inserts) if (from < end) credit(from, end);
	Automerge.free(then);
	return out;
}
// endregion
