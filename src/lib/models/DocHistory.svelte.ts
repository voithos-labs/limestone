import {
	historyCheckpoints,
	historyDelta,
	historyTextAt,
	type Checkpoint,
	type StateDelta
} from '#lib/services/history.js';
import { myself, personOf, type PersonRef } from '#lib/views/people.js';
import type MarkdownHandle from './MarkdownHandle.js';

export interface HistoryVersion {
	text: string;
	delta: StateDelta;
}

function toLineStart(before: string, piece: string): number {
	if (!piece.includes('\n')) return 0;
	let n = 0;
	while (n < before.length && !before.endsWith('\n', before.length - n)) {
		if (n >= piece.length || before[before.length - 1 - n] !== piece[piece.length - 1 - n])
			return 0;
		n++;
	}
	return n;
}

function settled(
	text: string,
	{ inserts, removals }: StateDelta,
	by?: PersonRef
): StateDelta['removals'] {
	return removals
		.filter((r) => r.text.trim())
		.map(({ at, text: gone }) => {
			const slid = toLineStart(text.slice(0, at), gone);
			at -= slid;
			gone = gone.slice(gone.length - slid) + gone.slice(0, gone.length - slid);
			const before = text.slice(0, at);
			const lineStart = before === '' || before.endsWith('\n');
			const lines = gone.includes('\n') || (lineStart && /^(\r?\n|$)/.test(text.slice(at)));
			const alone = lineStart && /^\s*(\n|$)/.test(text.slice(at));
			let to = at;
			if (lines) for (const ins of inserts) if (ins.from === to) to = ins.to;
			if (alone || to > at) to = text.slice(0, to).trimEnd().length;
			return { at: to, text: gone, lines, by };
		});
}

function you(): PersonRef {
	const me = myself();
	return me ? personOf(me) : { key: '', name: 'You', seed: '', stored: '' };
}

function painted(): Promise<void> {
	return new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
}

export default class DocHistory {
	readonly doc: MarkdownHandle;
	checkpoints = $state<Checkpoint[]>([]);
	index = $state(0);
	version = $state<HistoryVersion | null>(null);
	loading = $state(false);
	state = $state<'opening' | 'ready' | 'failed'>('opening');
	private seq = 0;
	private cache = new Map<string, HistoryVersion>();

	constructor(doc: MarkdownHandle) {
		this.doc = doc;
	}

	get count(): number {
		return this.checkpoints.length;
	}

	get shared(): boolean {
		const me = myself()?.id;
		return this.checkpoints.some((cp) => cp.by.some((p) => p.key !== me));
	}

	by(cp: Checkpoint | null): PersonRef[] {
		if (!cp) return [];
		return this.shared ? cp.by : [you()];
	}

	get atPresent(): boolean {
		return this.index >= this.checkpoints.length;
	}

	get selected(): Checkpoint | null {
		return this.checkpoints[this.index] ?? null;
	}

	async load(): Promise<void> {
		const seq = ++this.seq;
		if (this.state === 'failed') this.state = 'opening';
		await painted();
		if (seq !== this.seq) return;
		let checkpoints: Checkpoint[];
		try {
			checkpoints = await historyCheckpoints(this.doc);
		} catch (e) {
			console.error('history load failed', e);
			if (seq === this.seq && this.state !== 'ready') this.state = 'failed';
			return;
		}
		if (seq !== this.seq) return;
		this.state = 'ready';
		this.checkpoints = checkpoints;
		this.index = checkpoints.length;
		this.version = null;
		this.loading = false;
	}

	private async versionAt(i: number): Promise<HistoryVersion> {
		const cp = this.checkpoints[i];
		const prev = this.checkpoints[i - 1] ?? null;
		const key = [prev?.heads.join(), cp.heads.join()].join('\n');
		const held = this.cache.get(key);
		if (held) return held;
		const by = this.by(cp);
		const solo = this.shared ? null : you();
		const [text, delta] = await Promise.all([
			historyTextAt(this.doc, cp),
			historyDelta(this.doc, prev, cp)
		]);
		for (const ins of delta.inserts) {
			if (solo) ins.by = solo;
			const slid = toLineStart(text.slice(0, ins.from), text.slice(ins.from, ins.to));
			ins.from -= slid;
			ins.to -= slid;
		}
		delta.removals = settled(text, delta, by.length === 1 ? by[0] : undefined);
		const v = { text, delta };
		this.cache.set(key, v);
		return v;
	}

	async select(i: number): Promise<void> {
		const cps = this.checkpoints;
		const idx = Math.max(0, Math.min(cps.length, i));
		this.index = idx;
		const seq = ++this.seq;
		if (idx >= cps.length) {
			this.version = null;
			this.loading = false;
			return;
		}
		this.loading = true;
		const v = await this.versionAt(idx);
		if (seq !== this.seq) return;
		this.loading = false;
		this.version = v;
	}

	async selectAt(heads: string[], time: number): Promise<void> {
		const cps = this.checkpoints;
		const key = heads.join('\n');
		let i = cps.findIndex((cp) => cp.heads.join('\n') === key);
		if (i < 0) {
			for (let j = 0; j < cps.length; j++) if (cps[j].time <= time) i = j;
		}
		if (i >= 0) await this.select(i);
	}

	reset(): void {
		void this.select(this.checkpoints.length);
	}
}
