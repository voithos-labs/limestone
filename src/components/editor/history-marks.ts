/**
 * the marks a history version shows: what it added, tinted in the text, and a bar beside a block
 * whose text can't be tinted (a code block, a divider, math). The note editor paints them while
 * a version is previewed.
 */

import type { Block, Paint, PluginView } from '@voithos-labs/aragonite/plugin';
import type { EditorInstance } from '@voithos-labs/aragonite';
import type { StateDelta } from '#lib/services/history.js';
import { myself, type PersonRef } from '#lib/views/people.js';
import { avatarHue } from '#lib/util/avatarHue.js';

const HISTORY_INSERT_CLASS = 'hist-ins';
const HISTORY_BLOCK_CLASS = 'hist-block';

function tint(by?: PersonRef): { attrs?: { style: string } } {
	return by ? { attrs: { style: `--hue: ${avatarHue(by.seed, by.name)}` } } : {};
}

export function historyMarks(block: Block, delta: StateDelta | null): Paint[] {
	const added = delta?.inserts.filter((ins) => ins.from < block.to && ins.to > block.from) ?? [];
	if (!block.prose)
		return added.length
			? [{ type: 'block', class: HISTORY_BLOCK_CLASS, ...tint(added[0].by) }]
			: [];
	const marks: Paint[] = [];
	const start = block.byteAt(0);
	const end = block.byteAt(block.text.trimEnd().length);
	for (const removal of delta?.removals ?? []) {
		if (removal.at < block.from || removal.at > end) continue;
		marks.push({
			type: 'widget',
			at: Math.max(start, removal.at),
			side: 'before',
			view: removedText,
			data: removal
		});
	}
	for (const line of lines(block)) {
		for (const ins of added) {
			const from = Math.max(ins.from, line.from);
			const to = Math.min(ins.to, line.to);
			if (from < to)
				marks.push({ type: 'mark', from, to, class: HISTORY_INSERT_CLASS, ...tint(ins.by) });
		}
	}
	return marks;
}

const removedText: PluginView<{ paint: { data?: unknown } }> = (target, { paint }) => {
	const { text, by, lines } = paint.data as StateDelta['removals'][number];
	const el = document.createElement('del');
	el.className = 'hist-del';
	el.classList.toggle('lines', !!lines);
	if (by) el.style.setProperty('--hue', String(avatarHue(by.seed, by.name)));
	el.textContent = text.trim().replace(/\s*\n\s*/g, ' ');
	target.append(el);
	return {};
};

export interface Change {
	from: number;
	to: number;
	by?: PersonRef;
	removed: boolean;
}

export function changesIn({ text, delta }: { text: string; delta: StateDelta }): Change[] {
	const out: Change[] = delta.removals.map(({ at, by }) => ({
		from: at,
		to: at,
		by,
		removed: true
	}));
	for (const { from, to, by } of delta.inserts) {
		const added = text.slice(from, to);
		const start = added.search(/\S/);
		if (start >= 0)
			out.push({ from: from + start, to: from + added.trimEnd().length, by, removed: false });
	}
	return out.sort((a, b) => a.from - b.from);
}

export function placeChanges(
	editor: EditorInstance,
	scroller: HTMLElement,
	changes: { from: number; to: number }[]
): { top: number; height: number }[] {
	const list = scroller.querySelector('.block-list')?.getBoundingClientRect();
	if (!list) return [];
	const zero = scroller.getBoundingClientRect().top - scroller.scrollTop;
	const blocks = editor.doc.blocks;
	const spans = blocks.map(({ from, to }) => ({ from, to }));
	const boxes = blocks.map((b) => editor.view.boxOf(b));
	const first = boxes.findIndex(Boolean);
	const last = boxes.findLastIndex(Boolean);
	const tops: number[] = [];
	const heights: number[] = [];
	const share = (from: number, to: number, top: number, bottom: number) => {
		const lines = spans.slice(from, to).map((b) => 1 + Math.ceil((b.to - b.from) / LINE_CHARS));
		const unit = (bottom - top) / (lines.reduce((sum, n) => sum + n, 0) || 1);
		lines.forEach((n, i) => {
			tops[from + i] = top;
			heights[from + i] = n * unit;
			top += n * unit;
		});
	};
	if (first < 0) share(0, blocks.length, list.top, list.bottom);
	else {
		share(0, first, list.top, boxes[first]!.top);
		share(last + 1, blocks.length, boxes[last]!.bottom, list.bottom);
	}
	const edge = (at: number, side: 'top' | 'bottom'): number => {
		const i = spans.findLastIndex((b) => b.from <= at);
		if (i < 0) return list.top;
		const box = boxes[i];
		if (box) return (editor.view.caretBoxAt(at) ?? box)[side];
		const { from, to } = spans[i];
		return tops[i] + heights[i] * Math.min(1, (at - from) / Math.max(1, to - from));
	};
	return changes.map(({ from, to }) => {
		const top = edge(from, 'top');
		return { top: top - zero, height: Math.max(0, edge(to, 'bottom') - top) };
	});
}

const LINE_CHARS = 90;
const NAME_ROOM = 90;
const NAME_GAP = 6;

interface Name {
	el: HTMLElement;
	by: PersonRef;
	at: number;
	end: number;
}

function nameTag({ key, name, seed }: PersonRef): HTMLElement {
	const el = document.createElement('div');
	el.className = 'hist-name';
	el.style.setProperty('--hue', String(avatarHue(seed, name)));
	const label = document.createElement('span');
	label.textContent = key === myself()?.id ? 'You' : name.split(' ')[0];
	label.title = name;
	el.append(label);
	return el;
}

export function historyNames(editor: EditorInstance, changes: Change[]): () => void {
	const names: Name[] = [];
	for (const { from, to, by } of changes)
		if (by) names.push({ el: nameTag(by), by, at: from, end: to });

	const pins = names.map(({ el, at }) => editor.view.pin(el, at));
	const stop = editor.view.track(() => {
		const layer = names[0]?.el.parentElement;
		const page = layer?.closest('.editor');
		const column = page?.querySelector('.block-list');
		if (!layer || !page || !column) return;
		const edge = column.getBoundingClientRect().right - 24;
		const right = edge - layer.getBoundingClientRect().left;
		const beside = page.getBoundingClientRect().right - edge >= NAME_ROOM;
		const boxes = names.map(({ at }) => editor.view.caretBoxAt(at));
		const ends = names.map(({ end }) => editor.view.caretBoxAt(end));
		const widths = names.map(({ el }) => (el.firstElementChild as HTMLElement).offsetWidth);
		return () => {
			let last: { by: PersonRef; top: number; bottom: number; end: number } | null = null;
			names.forEach(({ el, by }, i) => {
				const box = boxes[i];
				if (!box) return;
				const bottom = ends[i]?.bottom ?? box.bottom;
				const level = !!last && Math.abs(box.top - last.top) < box.height / 2;
				const near = !!last && box.top - last.bottom < box.height;
				const repeats = near && last!.by.key === by.key;
				el.hidden = repeats;
				el.classList.toggle('beside', beside);
				if (repeats) {
					last!.bottom = Math.max(last!.bottom, bottom);
					return;
				}
				const from: number = level ? last!.end : right;
				const x = beside ? from + NAME_GAP : from - widths[i] - (level ? NAME_GAP : 0);
				el.style.setProperty('--x', `${x}px`);
				last = { by, top: box.top, bottom, end: beside ? x + widths[i] : x };
			});
		};
	});
	return () => {
		stop();
		for (const pin of pins) pin.off();
	};
}

// each line of the block's text, its line ending left out. a quote's > between lines isn't the
// block's text, so each line is placed on its own rather than as one span
function lines(block: Block): { from: number; to: number }[] {
	const out: { from: number; to: number }[] = [];
	const text = block.text;
	let start = 0;
	while (start < text.length) {
		const nl = text.indexOf('\n', start);
		let end = nl === -1 ? text.length : nl;
		if (end > start && text[end - 1] === '\r') end--;
		if (end > start) out.push({ from: block.byteAt(start), to: block.byteAt(end - 1) + 1 });
		start = nl === -1 ? text.length : nl + 1;
	}
	return out;
}
