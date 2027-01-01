import MarkdownHandle from '#lib/models/MarkdownHandle.js';
import type View from '#lib/models/View.svelte.js';
import type { BulkResult, MemberRow, ViewField } from '#lib/models/View.svelte.js';
import { invoke } from '@tauri-apps/api/core';
import { select } from '#lib/services/db.js';
import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
import { flushAll } from '#lib/services/platform.js';
import {
	DUE_FIELD,
	FINISHED_FIELD,
	SCHEDULED_FIELD,
	STATUS_FIELD,
	finishedToday,
	rawStatefulValue,
	repeatDay,
	repeatOf
} from '#lib/views/fieldValue.js';
import { isoDay } from '#lib/views/journalDays.svelte.js';
import { clearBoxes, latestDay, nextDay, parseRepeat, shiftDay } from '#lib/views/repeat.js';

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
	const time = anchor ? String(rawStatefulValue(row, DUE_FIELD)).slice(10) : '';
	return [{ field: DUE_FIELD, value: day + time }];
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
	const planned = rawStatefulValue(row, SCHEDULED_FIELD);
	return { field: DUE_FIELD, value: planned || nextDay(r, today(), shiftDay(today(), -1)) };
}

export function planTurn(row: MemberRow, done: boolean): Turn | null {
	const r = repeatOf(row);
	if (!r) return null;
	const now = today();
	const anchor = repeatDay(row) || now;
	if (done) {
		const day = nextDay(r, anchor, anchor > now ? anchor : now);
		const to: Write[] = [...dateWrites(row, day), { field: FINISHED_FIELD, value: now }];
		if (rawStatefulValue(row, SCHEDULED_FIELD)) to.push({ field: SCHEDULED_FIELD, value: null });
		return turnTo(row, to, true);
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

export async function settleRepeats(): Promise<void> {
	const at = (name: string) => `json_extract(properties, '$.views.todo.${name}')`;
	const rows = await select<Pick<MemberRow, 'id' | 'source_id' | 'rel_path'> & { day: string }>(
		`SELECT id, source_id, rel_path, ${at('scheduled')} AS day FROM documents
		 WHERE deleted_at IS NULL AND ${at('repeat')} IS NOT NULL
		   AND ${at('due')} IS NULL AND ${at('scheduled')} IS NOT NULL`
	);
	for (const { id, source_id: sourceId, rel_path, day } of rows) {
		if (!cloudStatus.canEdit(sourceId, rel_path, id)) continue;
		const write = (fieldName: string, value: string | null) =>
			invoke<BulkResult>('bulk_set_view_field', {
				sourceId,
				viewSlug: 'todo',
				fieldName,
				value,
				docIds: [id]
			});
		if ((await write('due', day)).failed === 0) await write('scheduled', null);
	}
}
