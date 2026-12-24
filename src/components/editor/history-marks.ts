/**
 * the marks a history version shows: what it added, tinted in the text, and a bar beside a block
 * whose text can't be tinted (a code block, a divider, math). The note editor paints them while
 * a version is previewed.
 */

import type { Block, Paint } from '@voithos-labs/aragonite/plugin';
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
	if (added.length === 0) return [];
	if (!block.prose) return [{ type: 'block', class: HISTORY_BLOCK_CLASS, ...tint(added[0].by) }];
	const marks: Paint[] = [];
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

const NAME_ROOM = 90;
const NAME_GAP = 6;

interface Name {
	el: HTMLElement;
	by: PersonRef;
	at: number;
	end: number;
}

function nameTag({ key, name, seed }: PersonRef, removed: boolean): HTMLElement {
	const el = document.createElement('div');
	el.className = 'hist-name';
	el.style.setProperty('--hue', String(avatarHue(seed, name)));
	const label = document.createElement('span');
	const who = key === myself()?.id ? 'You' : name.split(' ')[0];
	label.textContent = removed ? `${who} removed text` : who;
	label.title = name;
	el.append(label);
	return el;
}

export function historyNames(
	editor: EditorInstance,
	text: string,
	{ inserts, removals }: StateDelta,
	by: PersonRef[]
): () => void {
	const names: Name[] = [];
	for (const { from, to, by: writer } of inserts) {
		const added = text.slice(from, to);
		const words = added.search(/\S/);
		if (writer && words >= 0)
			names.push({
				el: nameTag(writer, false),
				by: writer,
				at: from + words,
				end: from + added.trimEnd().length
			});
	}
	if (!inserts.length && by.length === 1 && removals.length)
		names.push({ el: nameTag(by[0], true), by: by[0], at: removals[0].at, end: removals[0].at });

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
