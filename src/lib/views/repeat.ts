export type RepeatUnit = 'day' | 'week' | 'month';

export interface Repeat {
	every: number;
	unit: RepeatUnit;
	days: number[];
	date: number | null;
}

export interface Box {
	line: number;
	text: string;
	on: boolean;
}

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const DAY_NAMES = [
	'Sunday',
	'Monday',
	'Tuesday',
	'Wednesday',
	'Thursday',
	'Friday',
	'Saturday'
];
const RULE = /^every (?:(\d{1,2}) )?(day|week|month)s?(?: on ([a-z0-9, ]+))?$/;
const REACH = 366 * 9;
const WEEKDAYS = '1,2,3,4,5';

export function parseRepeat(value: unknown): Repeat | null {
	if (typeof value !== 'string') return null;
	const m = value.trim().toLowerCase().match(RULE);
	if (!m) return null;
	const every = m[1] ? Number(m[1]) : 1;
	if (every < 1) return null;
	const unit = m[2] as RepeatUnit;
	const on = (m[3] ?? '')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
	const days = unit === 'week' ? on.map((d) => DAYS.indexOf(d.slice(0, 3))) : [];
	if (days.includes(-1)) return null;
	const date = unit === 'month' && on.length ? Number(on[0]) : null;
	if (date !== null && !(date >= 1 && date <= 31)) return null;
	return { every, unit, days: [...new Set(days)].sort((a, b) => a - b), date };
}

export function formatRepeat(r: Repeat): string {
	const step = r.every === 1 ? `every ${r.unit}` : `every ${r.every} ${r.unit}s`;
	if (r.unit === 'week' && r.days.length)
		return `${step} on ${r.days.map((d) => DAYS[d]).join(', ')}`;
	if (r.unit === 'month' && r.date) return `${step} on ${r.date}`;
	return step;
}

export function repeatLabel(value: unknown): string {
	const r = parseRepeat(value);
	if (!r) return '';
	if (r.unit === 'week' && r.every === 1 && r.days.join() === WEEKDAYS) return 'Every weekday';
	const step = r.every === 1 ? `Every ${r.unit}` : `Every ${r.every} ${r.unit}s`;
	if (r.unit === 'month' && r.date) return `${step} on the ${ordinal(r.date)}`;
	if (r.unit !== 'week' || !r.days.length) return step;
	const days = r.days.map((d) => (r.days.length === 1 ? DAY_NAMES[d] : DAY_NAMES[d].slice(0, 3)));
	return `${step} on ${days.join(', ')}`;
}

function ordinal(n: number): string {
	const end = n % 100 > 10 && n % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
	return `${n}${end}`;
}

function toDate(iso: string): Date {
	const [y, m, d] = iso.split('-').map(Number);
	return new Date(Date.UTC(y, m - 1, d));
}

export function shiftDay(iso: string, n: number): string {
	const d = toDate(iso);
	d.setUTCDate(d.getUTCDate() + n);
	return d.toISOString().slice(0, 10);
}

export function dayGap(from: string, to: string): number {
	return Math.round((toDate(to).getTime() - toDate(from).getTime()) / 86400000);
}

function monday(iso: string): string {
	return shiftDay(iso, -((toDate(iso).getUTCDay() + 6) % 7));
}

export function fallsOn(r: Repeat, anchor: string, iso: string): boolean {
	const a = toDate(anchor);
	const d = toDate(iso);
	if (r.unit === 'day') return dayGap(anchor, iso) % r.every === 0;
	if (r.unit === 'week') {
		const days = r.days.length ? r.days : [a.getUTCDay()];
		return (
			days.includes(d.getUTCDay()) && (dayGap(monday(anchor), monday(iso)) / 7) % r.every === 0
		);
	}
	const months = (d.getUTCFullYear() - a.getUTCFullYear()) * 12 + d.getUTCMonth() - a.getUTCMonth();
	const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
	return months % r.every === 0 && d.getUTCDate() === Math.min(r.date ?? a.getUTCDate(), last);
}

export function nextDay(r: Repeat, anchor: string, after: string): string {
	for (let n = 1; n <= REACH; n++) {
		const day = shiftDay(after, n);
		if (fallsOn(r, anchor, day)) return day;
	}
	return shiftDay(after, 1);
}

export function latestDay(r: Repeat, anchor: string, until: string): string {
	for (let n = 0; n <= REACH; n++) {
		const day = shiftDay(until, -n);
		if (fallsOn(r, anchor, day)) return day;
	}
	return until;
}

const BOX = /^(\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)])\s+\[)([ xX])(\](?=\s|$)\s*)([^]*)$/;
const FENCE = /^\s*(?:>\s*)*(`{3,}|~{3,})([^]*)$/;

function mapBoxes(body: string, fn: (box: Box) => boolean): string {
	let fence: string | null = null;
	return body
		.split('\n')
		.map((raw, line) => {
			const mark = raw.match(FENCE);
			if (mark) {
				if (!fence) fence = mark[1];
				else if (mark[1].startsWith(fence) && !mark[2].trim()) fence = null;
				return raw;
			}
			const m = fence ? null : raw.match(BOX);
			if (!m) return raw;
			const on = m[2] !== ' ';
			const next = fn({ line, text: m[4].trim(), on });
			return next === on ? raw : `${m[1]}${next ? 'x' : ' '}${m[3]}${m[4]}`;
		})
		.join('\n');
}

export function readBoxes(body: string): Box[] {
	const out: Box[] = [];
	mapBoxes(body, (box) => {
		out.push(box);
		return box.on;
	});
	return out;
}

export function countBoxes(boxes: Box[]): string {
	return boxes.length ? `${boxes.filter((b) => b.on).length}/${boxes.length}` : '';
}

export function clearBoxes(body: string): string {
	return mapBoxes(body, () => false);
}

export function setBox(body: string, box: Box, on: boolean): string {
	return mapBoxes(body, (b) => (b.line === box.line && b.text === box.text ? on : b.on));
}
