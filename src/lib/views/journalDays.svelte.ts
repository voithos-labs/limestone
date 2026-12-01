const PAST_DAYS = 365;
const FUTURE_DAYS = 365;
const JUMP_MARGIN = 180;
export const WINDOW_DAYS = PAST_DAYS + FUTURE_DAYS + 2;

export function startOfDay(d: Date): Date {
	return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d: Date, n: number): Date {
	return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

export function parseDay(s: unknown): Date | null {
	if (typeof s !== 'string') return null;
	const parts = s.split('-').map(Number);
	if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
	const d = new Date(parts[0], parts[1] - 1, parts[2]);
	return isNaN(d.getTime()) ? null : d;
}

export function isoDay(d: Date): string {
	const m = String(d.getMonth() + 1).padStart(2, '0');
	const day = String(d.getDate()).padStart(2, '0');
	return `${d.getFullYear()}-${m}-${day}`;
}

export function sameDay(a: Date, b: Date): boolean {
	return a.getTime() === b.getTime();
}

export function fullDate(d: Date): string {
	return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
}

export function daysBetween(from: Date, to: Date): number {
	return Math.round((to.getTime() - from.getTime()) / 86400000);
}

export function windowStartFor(d: Date, today: Date): Date {
	const lo = addDays(d, JUMP_MARGIN + 1 - WINDOW_DAYS);
	const hi = addDays(d, -JUMP_MARGIN);
	const def = addDays(today, -PAST_DAYS);
	if (def.getTime() < lo.getTime()) return lo;
	if (def.getTime() > hi.getTime()) return hi;
	return def;
}

export class DayClock {
	today = $state(startOfDay(new Date()));

	constructor() {
		$effect(() => {
			void this.today;
			const now = new Date();
			const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
			const id = setTimeout(this.refresh, midnight.getTime() - now.getTime() + 1000);
			return () => clearTimeout(id);
		});
		$effect(() => {
			document.addEventListener('visibilitychange', this.refresh);
			window.addEventListener('focus', this.refresh);
			return () => {
				document.removeEventListener('visibilitychange', this.refresh);
				window.removeEventListener('focus', this.refresh);
			};
		});
	}

	private refresh = () => {
		const t = startOfDay(new Date());
		if (!sameDay(t, this.today)) this.today = t;
	};
}
