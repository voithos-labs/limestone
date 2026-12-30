import { CalendarArrowDown, CalendarDays, Sunrise } from '@lucide/svelte';
import type { CtxEntry, CtxPanel } from '#lib/overlays.svelte.js';
import { addDays, isoDay } from '#lib/views/journalDays.svelte.js';

export function scheduleEntries(
	value: unknown,
	panel: CtxPanel,
	write: (value: string) => void
): CtxEntry[] {
	const today = new Date();
	const current = String(value ?? '');
	const toMonday = (8 - today.getDay()) % 7 || 7;
	const on = (label: string, icon: typeof Sunrise, days: number) => {
		const day = isoDay(addDays(today, days));
		return {
			label,
			icon,
			checked: current.startsWith(day) || undefined,
			action: () => write(day + current.slice(10))
		};
	};
	return [
		on('Tomorrow', Sunrise, 1),
		...(toMonday > 1 ? [on('Next Monday', CalendarArrowDown, toMonday)] : []),
		{ label: 'Pick a day', icon: CalendarDays, panel }
	];
}
