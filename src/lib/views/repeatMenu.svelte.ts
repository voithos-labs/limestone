import type { CtxEntry, MenuEntry } from '#lib/overlays.svelte.js';
import { isMenuItem } from '#lib/overlays.svelte.js';
import { isoDay, parseDay } from '#lib/views/journalDays.svelte.js';
import { formatRepeat, parseRepeat, repeatLabel, type Repeat } from '#lib/views/repeat.js';

const NONE = 'none';
const CUSTOM = 'custom';
const WORKDAYS = [1, 2, 3, 4, 5];

type Ask = { value: unknown; from: Date; done: (value: string) => void };

class RepeatPrompt {
	current: Ask | null = $state.raw(null);

	ask(ask: Ask): void {
		this.current = ask;
	}

	close(): void {
		this.current = null;
	}

	answer(value: string): void {
		const ask = this.current;
		this.current = null;
		if (ask && value !== ask.value) ask.done(value);
	}
}

export const repeatPrompt = new RepeatPrompt();

export function repeatMenu(
	value: unknown,
	day: string | undefined,
	onChange: (value: string | null) => void
): { items: MenuEntry[]; selected: string; pick: (value: string) => void } {
	const from = parseDay((day ?? '').slice(0, 10)) ?? parseDay(isoDay(new Date()))!;
	const rule = parseRepeat(value);
	const selected = rule ? formatRepeat(rule) : NONE;
	const make = (unit: Repeat['unit'], days: number[] = []) =>
		formatRepeat({ every: 1, unit, days, date: unit === 'month' ? from.getDate() : null });
	const common = [
		make('day'),
		make('week', WORKDAYS),
		make('week', [from.getDay()]),
		make('month')
	];
	if (rule && !common.includes(selected)) common.push(selected);
	return {
		selected,
		items: [
			{ value: NONE, label: "Doesn't repeat" },
			...common.map((r) => ({ value: r, label: repeatLabel(r) })),
			{ kind: 'divider' },
			{ value: CUSTOM, label: 'Custom…' }
		],
		pick: (v) => {
			if (v === CUSTOM) repeatPrompt.ask({ value: rule ? selected : null, from, done: onChange });
			else if (v !== selected) onChange(v === NONE ? null : v);
		}
	};
}

export function repeatEntries(
	value: unknown,
	day: string | undefined,
	onChange: (value: string | null) => void
): CtxEntry[] {
	const { items, selected, pick } = repeatMenu(value, day, onChange);
	return items.map((i) =>
		isMenuItem(i)
			? { label: i.label, checked: i.value === selected, action: () => pick(i.value) }
			: { divider: true }
	);
}
