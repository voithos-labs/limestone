import MarkdownHandle from '#lib/models/MarkdownHandle.js';
import type View from '#lib/models/View.svelte.js';
import type { BulkResult, MemberRow, ViewField } from '#lib/models/View.svelte.js';
import { TODO_DUE, TODO_SCHEDULED } from '#lib/models/View.svelte.js';
import { flushAll } from '#lib/services/platform.js';
import {
	DUE_FIELD,
	FINISHED_FIELD,
	SCHEDULED_FIELD,
	STATUS_FIELD,
	finishedToday,
	rawStatefulValue,
	repeatDay,
	repeatOf,
	todoDay
} from '#lib/views/fieldValue.js';
import { isoDay } from '#lib/views/journalDays.svelte.js';
import {
	clearBoxes,
	dayGap,
	latestDay,
	nextDay,
	parseRepeat,
	shiftDay
} from '#lib/views/repeat.js';

export type Write = { field: ViewField; value: unknown };

export interface Turn {
	row: MemberRow;
	from: Write[];
	to: Write[];
	clears: boolean;
	before: string | null;
	after: string | null;
}

const turns = new Map<string, Turn>();

const today = () => isoDay(new Date());

function dateWrites(row: MemberRow, day: string): Write[] {
	const anchor = repeatDay(row);
	if (!anchor) return [{ field: SCHEDULED_FIELD, value: day }];
	const gap = dayGap(anchor, day);
	return [
		{ id: TODO_SCHEDULED, field: SCHEDULED_FIELD },
		{ id: TODO_DUE, field: DUE_FIELD }
	]
		.filter(({ id }) => todoDay(row, id))
		.map(({ id, field }) => ({
			field,
			value: shiftDay(todoDay(row, id), gap) + String(rawStatefulValue(row, field)).slice(10)
		}));
}

function turnTo(row: MemberRow, writes: Write[], clears: boolean): Turn {
	const to = [...writes];
	if (clears && rawStatefulValue(row, STATUS_FIELD)) to.push({ field: STATUS_FIELD, value: null });
	const from = to.map(({ field }) => ({ field, value: rawStatefulValue(row, field) }));
	return { row, from, to, clears, before: null, after: null };
}

export function repeatStart(row: MemberRow, value: unknown): Write | null {
	const r = parseRepeat(value);
	if (!r || repeatDay(row)) return null;
	return { field: SCHEDULED_FIELD, value: nextDay(r, today(), shiftDay(today(), -1)) };
}

export function skipDay(row: MemberRow): string | null {
	const r = repeatOf(row);
	return r ? nextDay(r, repeatDay(row) || today(), today()) : null;
}

export function planTurn(row: MemberRow, done: boolean): Turn | null {
	const r = repeatOf(row);
	if (!r) return null;
	const now = today();
	const anchor = repeatDay(row) || now;
	if (done) {
		const day = nextDay(r, anchor, anchor > now ? anchor : now);
		return turnTo(row, [...dateWrites(row, day), { field: FINISHED_FIELD, value: now }], true);
	}
	if (!finishedToday(row)) return null;
	const last = turns.get(row.id);
	if (last && last.to.every((w) => rawStatefulValue(row, w.field) === w.value)) return flip(last);
	return turnTo(
		row,
		[...dateWrites(row, latestDay(r, anchor, now)), { field: FINISHED_FIELD, value: null }],
		false
	);
}

export function planCatchUp(row: MemberRow): Turn | null {
	const r = repeatOf(row);
	const anchor = repeatDay(row);
	if (!r || !anchor || anchor >= today()) return null;
	const day = latestDay(r, anchor, today());
	return day <= anchor ? null : turnTo(row, dateWrites(row, day), true);
}

export function flip(turn: Turn): Turn {
	return { ...turn, from: turn.to, to: turn.from, before: turn.after, after: turn.before };
}

export async function changeBody(
	row: MemberRow,
	change: (body: string) => string
): Promise<{ before: string; after: string } | null> {
	if (row.document_type !== 'md') return null;
	await flushAll();
	const doc = await MarkdownHandle.fromID(row.id);
	const before = await doc.loadContent(true);
	const after = change(before);
	if (after !== before) await doc.saveContent(after);
	return { before, after };
}

export async function runTurn(view: View, turn: Turn): Promise<BulkResult | null> {
	const { before, after } = turn;
	if (before !== null && after !== null) {
		if (before !== after) await changeBody(turn.row, (body) => (body === before ? after : body));
	} else if (turn.clears) {
		const changed = await changeBody(turn.row, clearBoxes);
		turn.before = changed?.before ?? null;
		turn.after = changed?.after ?? null;
	}
	for (const w of turn.to) {
		const result = await view.writeFieldValue(turn.row.source_id, w.field, w.value, [turn.row.id]);
		if (result.failed > 0 || result.source_unreachable) return result;
	}
	if (turn.to.some((w) => w.field === FINISHED_FIELD && w.value === today()))
		turns.set(turn.row.id, turn);
	else turns.delete(turn.row.id);
	return null;
}
