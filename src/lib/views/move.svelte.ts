import { tick } from 'svelte';

import MarkdownHandle from '#lib/models/MarkdownHandle.js';
import Doc, { type AnyDoc } from '#lib/models/Doc.js';
import Folder, { folderId, folderIdPath, folderIdSource } from '#lib/models/Folder.js';
import {
	dirOf,
	leftProjectKeys,
	readDocKeys,
	readViewKeys,
	writeViewKeys,
	type KeptValue
} from '#lib/models/View.svelte.js';
import { history } from '#lib/views/FaceRows.svelte.js';
import { mark, errorKind, toasts, undoHint } from '#lib/overlays.svelte.js';
import { getSource, sourceName, type Source } from '#lib/models/Source.js';
import { flushAll } from '#lib/services/platform.js';
import { plan } from '#lib/services/plan.svelte.js';
import { copyIntoShare, describeShareError, dropCopy, sendShareCopy } from '#lib/services/cloud.js';
import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';

// Moving things between places by drag: a document or folder picked up in one list and dropped
// on a folder chip or a breadcrumb. Native drag and drop (the window's Tauri drag-drop is off
// so the DOM gets the events); the payload also sits here because `dataTransfer` is sealed
// until the drop, and targets want to judge it while hovering

export const MOVE_MIME = 'application/x-limestone-move';

export type MovePayload = { kind: 'doc' | 'folder'; id: string };

let current: MovePayload | null = null;

// `pill`: drag a small titled pill instead of the element itself (for wide list rows)
export function startMove(e: DragEvent, p: MovePayload, pill?: string) {
	if (!e.dataTransfer) return;
	e.dataTransfer.setData(MOVE_MIME, JSON.stringify(p));
	e.dataTransfer.effectAllowed = 'move';
	if (pill !== undefined) setPillImage(e.dataTransfer, pill);
	current = p;
	startEdgeScroll();
}

const FILE_ICON =
	'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>';

// the pill only needs to exist through dragstart
function setPillImage(dt: DataTransfer, title: string) {
	const pill = document.createElement('div');
	pill.className = 'drag-pill';
	pill.innerHTML = FILE_ICON;
	const label = document.createElement('span');
	label.textContent = title;
	pill.append(label);
	document.body.append(pill);
	dt.setDragImage(pill, 12, 12);
	requestAnimationFrame(() => pill.remove());
}

export function endMove() {
	current = null;
	stopEdgeScroll();
}

const EDGE = 56;
const MAX_STEP = 16;

let pointer: { x: number; y: number } | null = null;
let frame = 0;

function scrollerAt(x: number, y: number): HTMLElement | null {
	let el = document.elementFromPoint(x, y) as HTMLElement | null;
	while (el && el !== document.body) {
		const oy = getComputedStyle(el).overflowY;
		if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight - el.clientHeight > 1) return el;
		el = el.parentElement;
	}
	return null;
}

function onDragMove(e: DragEvent) {
	pointer = { x: e.clientX, y: e.clientY };
}

function edgeScrollFrame() {
	frame = requestAnimationFrame(edgeScrollFrame);
	if (!pointer) return;
	const el = scrollerAt(pointer.x, pointer.y);
	if (!el) return;
	const r = el.getBoundingClientRect();
	const fromTop = pointer.y - r.top;
	const fromBottom = r.bottom - pointer.y;
	let step = 0;
	if (fromTop < EDGE) step = -MAX_STEP * (1 - fromTop / EDGE);
	else if (fromBottom < EDGE) step = MAX_STEP * (1 - fromBottom / EDGE);
	if (step) el.scrollTop += step;
}

function startEdgeScroll() {
	pointer = null;
	window.addEventListener('dragover', onDragMove);
	frame = requestAnimationFrame(edgeScrollFrame);
}

function stopEdgeScroll() {
	window.removeEventListener('dragover', onDragMove);
	cancelAnimationFrame(frame);
	pointer = null;
}

export function movingNow(): MovePayload | null {
	return current;
}

export function isMove(e: DragEvent): boolean {
	return !!e.dataTransfer?.types.includes(MOVE_MIME);
}

export function readMove(e: DragEvent): MovePayload | null {
	const raw = e.dataTransfer?.getData(MOVE_MIME);
	if (raw) {
		try {
			return JSON.parse(raw) as MovePayload;
		} catch {
			/* fall through to the held copy */
		}
	}
	return current;
}

export function canMoveInto(targetId: string, p: MovePayload | null): boolean {
	if (!cloudStatus.canPlace(folderIdSource(targetId), folderIdPath(targetId))) return false;
	if (p?.kind !== 'folder') return true;
	if (folderIdSource(p.id) !== folderIdSource(targetId)) return false;
	const from = folderIdPath(p.id);
	const to = folderIdPath(targetId);
	if (!cloudStatus.canChangeFolder(folderIdSource(p.id), from)) return false;
	const parent = from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : '';
	return to !== from && !to.startsWith(from + '/') && to !== parent;
}

export async function moveAllInto(targetId: string, items: MovePayload[]): Promise<boolean> {
	const batch = new MoveBatch(items.length);
	let moved = false;
	for (const p of items) {
		batch.remaining--;
		if (await moveInto(targetId, p, batch)) moved = true;
	}
	return moved;
}

export async function moveInto(
	targetId: string,
	p: MovePayload,
	batch = new MoveBatch(),
	undo: MoveUndo = {}
): Promise<boolean> {
	const sourceId = folderIdSource(targetId);
	const targetPath = folderIdPath(targetId);
	let subject =
		p.kind === 'doc' ? 'This note' : mark('folder', folderIdPath(p.id).split('/').pop() ?? '');
	try {
		if (p.kind === 'doc') {
			const d = await Doc.load(p.id);
			subject = mark('note', d.title);
			const file = d.relPath.split('/').pop() ?? d.relPath;
			const newRel = targetPath ? `${targetPath}/${file}` : file;
			if (d.source.id === sourceId && newRel === d.relPath) return false;
			const target = d.source.id === sourceId ? d.source : await getSource(sourceId);
			return await moveNote(d, target, newRel, batch);
		}
		if (!canMoveInto(targetId, p)) return false;
		const fp = folderIdPath(p.id);
		const name = fp.split('/').pop() ?? fp;
		const dest = targetPath ? `${targetPath}/${name}` : name;
		return (await moveFolder(sourceId, fp, dest, batch, undo)) !== null;
	} catch (e) {
		Folder.reportOpError(e, `${subject} couldn't be moved.`);
		return false;
	}
}

export async function moveIntoWithUndo(targetId: string, p: MovePayload, into: string) {
	if (p.kind === 'folder') return void (await moveInto(targetId, p));
	const sourceId = folderIdSource(targetId);
	const back: { doc: AnyDoc; from: string; kept: KeptValue[] } | null = await (async () => {
		const doc = await Doc.load(p.id);
		if (doc.source.id !== sourceId) return null;
		await flushAll();
		const from = doc.relPath;
		const keys = await leftProjectKeys(
			{ sourceId, dir: dirOf(from) },
			{ sourceId, dir: folderIdPath(targetId) }
		);
		return { doc, from, kept: await readDocKeys(doc.id, keys) };
	})().catch(() => null);
	if (!(await moveInto(targetId, p))) return;
	const label = `Moved to ${into}`;
	if (!back) return void toasts.push(`${label}.`);
	undoHint.show(label, async () => {
		try {
			if (!(await moveNote(back.doc, back.doc.source, back.from))) return;
			await writeViewKeys(sourceId, back.kept);
		} catch (e) {
			Folder.reportOpError(e, `${mark('note', back.doc.title)} couldn't be moved back.`);
		}
	});
}

export type ConflictChoice = 'keep' | 'replace' | 'cancel';
export type ConflictKind = 'note' | 'folder';

type Conflict = { kind: ConflictKind; name: string; into: string; remaining: number };
type Answer = { choice: ConflictChoice; all: boolean };

export class MoveBatch {
	remaining: number;
	decided: Partial<Record<ConflictKind, ConflictChoice>> = {};

	constructor(remaining = 0) {
		this.remaining = remaining;
	}
}

class MoveConflictController {
	current = $state<Conflict | null>(null);
	onReplaced: ((docId: string) => void) | null = null;
	private settle: ((a: Answer) => void) | null = null;
	private queue: Promise<unknown> = Promise.resolve();

	ask(conflict: Conflict): Promise<Answer> {
		const next = this.queue.then(
			() =>
				new Promise<Answer>((resolve) => {
					this.current = conflict;
					this.settle = resolve;
				})
		);
		this.queue = next;
		return next;
	}

	answer(choice: ConflictChoice, all = false): void {
		const settle = this.settle;
		this.current = null;
		this.settle = null;
		settle?.({ choice, all });
	}
}

export const moveConflict = new MoveConflictController();

type ShareMove = { doc: MarkdownHandle; target: Source; dir: string };

class ShareMoveController {
	current = $state.raw<ShareMove | null>(null);
	busy = $state(false);
	error = $state('');
	onMoved: ((docId: string, copy: MarkdownHandle) => void) | null = null;
	private settle: ((moved: boolean) => void) | null = null;
	private made: MarkdownHandle | null = null;
	private sent = false;

	readonly title = $derived(
		this.current ? `Move to ${this.current.dir.split('/').pop() || 'shared notes'}?` : ''
	);
	readonly body = $derived.by(() => {
		if (!this.current) return '';
		const { doc, target, dir } = this.current;
		const owner = cloudStatus.guest(target.id)?.owner;
		const name = owner?.name || owner?.email || 'The owner';
		const others = new Set(
			cloudStatus
				.people(target.id, `${dir}/`)
				.filter((g) => g.user_id !== cloudStatus.me && g.email !== owner?.email)
				.map((g) => g.email)
		).size;
		const who = others ? `${name} and ${others} ${others === 1 ? 'other' : 'others'}` : name;
		const lose = cloudStatus.people(doc.source.id, doc.relPath, doc.id).length
			? ' People you shared it with before will lose it.'
			: '';
		return `${who} will be able to see this note and its history, and it will belong to ${name}. Your original goes to your deleted notes.${lose}`;
	});

	ask(move: ShareMove): Promise<boolean> {
		this.close();
		this.error = '';
		this.current = move;
		return new Promise((resolve) => (this.settle = resolve));
	}

	async run(): Promise<boolean> {
		const move = this.current!;
		const { doc, target, dir } = move;
		this.busy = true;
		this.error = '';
		try {
			const copy = (this.made ??= await copyIntoShare(doc, target, dir));
			if (!this.sent && !(await sendShareCopy(copy))) {
				this.made = null;
				await dropCopy(copy);
				this.error = "You can't add notes to this folder any more.";
				return false;
			}
			this.sent = true;
			await plan.rename({ [doc.id]: copy.id });
			this.onMoved?.(doc.id, copy);
			await tick();
			await flushAll();
			await doc.delete();
			if (this.current === move) this.close(true);
			return true;
		} catch (e) {
			console.error('moving into a share failed', e);
			this.error = describeShareError(e);
			return false;
		} finally {
			this.busy = false;
		}
	}

	close(moved = false): void {
		const settle = this.settle;
		const left = this.sent ? null : this.made;
		this.current = null;
		this.settle = null;
		this.made = null;
		this.sent = false;
		if (left) dropCopy(left).catch((e) => console.error('removing an unsent copy failed', e));
		settle?.(moved);
	}
}

export const shareMove = new ShareMoveController();

async function decide(batch: MoveBatch, conflict: Omit<Conflict, 'remaining'>) {
	const known = batch.decided[conflict.kind];
	if (known) return known;
	const { choice, all } = await moveConflict.ask({ ...conflict, remaining: batch.remaining });
	if (all) batch.decided[conflict.kind] = choice;
	return choice;
}

function numbered(rel: string, n: number, file: boolean): string {
	const cut = rel.lastIndexOf('/') + 1;
	const leaf = rel.slice(cut);
	const dot = file ? leaf.lastIndexOf('.') : -1;
	const stem = dot > 0 ? leaf.slice(0, dot) : leaf;
	return `${rel.slice(0, cut)}${stem} ${n}${leaf.slice(stem.length)}`;
}

async function keepBoth<T>(
	rel: string,
	file: boolean,
	go: (rel: string) => Promise<T>
): Promise<T> {
	for (let n = 2; ; n++) {
		try {
			return await go(numbered(rel, n, file));
		} catch (e) {
			if (errorKind(e) !== 'already_exists' || n >= 99) throw e;
		}
	}
}

function placeMark(source: Source, rel: string): string {
	const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
	return dir ? mark('folder', dir.split('/').pop()!) : mark('source', sourceName(source));
}

export async function moveNote(
	doc: AnyDoc,
	target: Source,
	newRel: string,
	batch = new MoveBatch()
): Promise<boolean> {
	const dir = newRel.split('/').slice(0, -1).join('/');
	if (!cloudStatus.canPlace(target.id, dir)) {
		toasts.push("You can't move notes there.");
		return false;
	}
	if (target.id !== doc.source.id) {
		if (cloudStatus.guest(doc.source.id)) {
			toasts.push("Shared notes can't be moved out. Use Copy to your notes instead.");
			return false;
		}
		if (cloudStatus.guest(target.id)) {
			if (doc instanceof MarkdownHandle) return shareMove.ask({ doc, target, dir });
			toasts.push("PDFs can't be moved into shared folders yet.");
			return false;
		}
	} else if (dir !== dirOf(doc.relPath) && !cloudStatus.canDelete(target.id, doc.relPath)) {
		toasts.push("You can't move that out of its folder.");
		return false;
	}
	const go = (rel: string) =>
		target.id === doc.source.id ? doc.moveToPath(rel) : doc.moveToSource(target, rel);
	try {
		await go(newRel);
		return true;
	} catch (e) {
		if (errorKind(e) !== 'already_exists') throw e;
	}
	const choice = await decide(batch, {
		kind: 'note',
		name: doc.title,
		into: placeMark(target, newRel)
	});
	if (choice === 'cancel') return false;
	if (choice === 'replace') {
		await flushAll();
		const replaced = await MarkdownHandle.trashAt(target, newRel);
		if (replaced) moveConflict.onReplaced?.(replaced);
		await go(newRel);
	} else {
		await keepBoth(newRel, true, go);
	}
	return true;
}

export type MoveUndo = { owner?: string; onChanged?: () => unknown };

async function propsLeftBehind(sourceId: string, from: string, to: string): Promise<KeptValue[]> {
	await flushAll();
	const keys = await leftProjectKeys({ sourceId, dir: dirOf(from) }, { sourceId, dir: dirOf(to) });
	return readViewKeys(sourceId, folderId(sourceId, from), keys);
}

export async function moveFolderWithUndo(
	sourceId: string,
	from: string,
	to: string,
	{ owner, onChanged }: MoveUndo = {}
): Promise<string> {
	let kept = await propsLeftBehind(sourceId, from, to);
	const id = await Folder.move(sourceId, from, to);
	const subject = mark('folder', from.split('/').pop() ?? from);
	const back = async () => {
		try {
			await Folder.move(sourceId, to, from);
			await writeViewKeys(sourceId, kept);
		} catch (e) {
			Folder.reportOpError(e, `${subject} couldn't be moved back.`);
		}
		onChanged?.();
	};
	const forward = async () => {
		try {
			kept = await propsLeftBehind(sourceId, from, to);
			await Folder.move(sourceId, from, to);
		} catch (e) {
			Folder.reportOpError(e, `${subject} couldn't be moved.`);
		}
		onChanged?.();
	};
	if (owner) history.push(owner, { back, forward, label: 'Folder moved' });
	else undoHint.show('Folder moved', back);
	return id;
}

export async function moveFolder(
	sourceId: string,
	fromPath: string,
	toPath: string,
	batch = new MoveBatch(),
	undo: MoveUndo = {}
): Promise<string | null> {
	const go = (rel: string) => moveFolderWithUndo(sourceId, fromPath, rel, undo);
	try {
		return await go(toPath);
	} catch (e) {
		if (errorKind(e) !== 'already_exists') throw e;
	}
	const choice = await decide(batch, {
		kind: 'folder',
		name: fromPath.split('/').pop()!,
		into: placeMark(await getSource(sourceId), toPath)
	});
	return choice === 'cancel' ? null : keepBoth(toPath, false, go);
}
