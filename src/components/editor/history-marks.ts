/**
 * the marks a history version shows: what it added, tinted in the text, and a bar beside a block
 * whose text can't be tinted (a code block, a table, a divider). The note editor paints them while
 * a version is previewed.
 */

import type { Block, Paint } from '@voithos-labs/aragonite/plugin';
import type { StateDelta } from '#lib/services/history.js';

export const HISTORY_INSERT_CLASS = 'hist-ins';
export const HISTORY_BLOCK_CLASS = 'hist-block';

export function historyMarks(block: Block, delta: StateDelta | null): Paint[] {
	const added = delta?.inserts.filter((ins) => ins.from < block.to && ins.to > block.from) ?? [];
	if (added.length === 0) return [];
	if (!block.prose) return [{ type: 'block', class: HISTORY_BLOCK_CLASS }];
	const marks: Paint[] = [];
	for (const line of lines(block)) {
		for (const ins of added) {
			const from = Math.max(ins.from, line.from);
			const to = Math.min(ins.to, line.to);
			if (from < to) marks.push({ type: 'mark', from, to, class: HISTORY_INSERT_CLASS });
		}
	}
	return marks;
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
