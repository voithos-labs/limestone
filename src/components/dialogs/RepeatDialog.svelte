<script lang="ts">
	import { modal } from '#lib/focus.js';
	import { untrack } from 'svelte';
	import { ChevronDown } from '@lucide/svelte';
	import { clickAway } from '#lib/overlays.svelte.js';
	import { DAY_NAMES, formatRepeat, parseRepeat, type RepeatUnit } from '#lib/views/repeat.js';
	import { repeatPrompt } from '#lib/views/repeatMenu.svelte.js';
	import Menu from '../ui/Menu.svelte';

	const UNITS: RepeatUnit[] = ['day', 'week', 'month'];

	const asked = $derived(repeatPrompt.current);
	let every: number | null = $state(1);
	let unit: RepeatUnit = $state('week');
	let days: number[] = $state([]);
	let date = $state(1);
	let unitOpen = $state(false);
	let unitEl: HTMLElement | null = $state(null);
	const count = $derived(Math.max(1, Math.min(99, Math.round(every ?? 1))));

	$effect.pre(() => {
		if (!asked) return;
		untrack(() => {
			const rule = parseRepeat(asked.value);
			every = rule?.every ?? 1;
			unit = rule?.unit ?? 'week';
			days = rule?.days.length ? [...rule.days] : [asked.from.getDay()];
			date = rule?.date ?? asked.from.getDate();
			unitOpen = false;
		});
	});

	function toggleDay(d: number) {
		const next = days.includes(d) ? days.filter((x) => x !== d) : [...days, d];
		if (next.length) days = next.sort((a, b) => a - b);
	}

	function save() {
		repeatPrompt.answer(
			formatRepeat({
				every: count,
				unit,
				days: unit === 'week' ? days : [],
				date: unit === 'month' ? date : null
			})
		);
	}

	function onKey(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			if (unitOpen) unitOpen = false;
			else repeatPrompt.close();
			e.preventDefault();
		} else if (unitOpen) {
			return;
		} else if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
			save();
			e.preventDefault();
		}
		e.stopPropagation();
	}

	function focus(node: HTMLInputElement) {
		node.focus();
		node.select();
	}
</script>

{#if asked}
	<div
		class="overlay dialog-layer"
		onclick={clickAway(() => repeatPrompt.close())}
		onkeydown={onKey}
		role="presentation"
	>
		<div
			class="dialog"
			onclick={(e) => e.stopPropagation()}
			onkeydown={onKey}
			use:modal
			role="dialog"
			aria-label="Custom repeat"
			tabindex="-1"
		>
			<h3 class="title">Custom repeat</h3>
			<div class="every">
				<span>Every</span>
				<input class="num" type="number" min="1" max="99" bind:value={every} use:focus />
				<button
					class="unit"
					type="button"
					bind:this={unitEl}
					onclick={() => (unitOpen = !unitOpen)}
				>
					{unit}{count === 1 ? '' : 's'}
					<ChevronDown size={13} strokeWidth={2} />
				</button>
				{#if unit === 'month'}<span class="on">on day {date}</span>{/if}
			</div>
			{#if unit === 'week'}
				<div class="days">
					{#each DAY_NAMES as name, d (d)}
						<button
							class="day"
							class:selected={days.includes(d)}
							type="button"
							aria-pressed={days.includes(d)}
							aria-label={name}
							onclick={() => toggleDay(d)}
						>
							{name.slice(0, 2)}
						</button>
					{/each}
				</div>
			{/if}
			<div class="actions">
				<button class="btn" type="button" onclick={() => repeatPrompt.close()}>Cancel</button>
				<button class="btn primary" type="button" onclick={save}>Save</button>
			</div>
			<Menu
				bind:open={unitOpen}
				anchor={unitEl}
				items={UNITS.map((u) => ({ value: u, label: count === 1 ? u : `${u}s` }))}
				selected={unit}
				onSelect={(u) => (unit = u as RepeatUnit)}
				minWidth={110}
			/>
		</div>
	</div>
{/if}

<style>
	.dialog {
		--w: min(300px, 100vw - 32px);
		padding: 20px;
		font-family: var(--font-ui);
		font-size: 13px;
		color: var(--color-text-primary);
	}

	.title {
		margin: 0 0 14px;
		font-size: 15px;
		font-weight: 600;
		letter-spacing: -0.01em;
	}

	.every {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.num,
	.unit {
		box-sizing: border-box;
		height: 30px;
		border: none;
		border-radius: 6px;
		background: var(--chip-bg);
		font: inherit;
		color: inherit;
		outline: none;
		transition: background-color 120ms ease;
	}

	.num {
		width: 44px;
		padding: 0;
		text-align: center;
		appearance: textfield;
		-moz-appearance: textfield;
	}

	.num::-webkit-inner-spin-button {
		appearance: none;
		-webkit-appearance: none;
	}

	.unit {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 0 10px;
		cursor: pointer;
	}

	.num:hover,
	.num:focus,
	.unit:hover,
	.unit:focus-visible {
		background: var(--chip-bg-hover);
	}

	.on {
		color: var(--color-ui-muted);
	}

	.days {
		display: flex;
		justify-content: space-between;
		margin-top: 14px;
	}

	.day {
		width: 32px;
		height: 32px;
		padding: 0;
		border: 0;
		border-radius: 7px;
		background: transparent;
		font: inherit;
		font-size: 12px;
		color: inherit;
		cursor: pointer;
		transition:
			background-color 100ms ease,
			color 100ms ease;
	}

	.day:hover {
		background: var(--chip-bg-hover);
	}

	.day.selected,
	.day.selected:hover {
		background: var(--color-accent);
		color: var(--color-accent-contrast);
	}

	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 20px;
	}

	.btn {
		height: 32px;
		padding: 0 14px;
		border: none;
		border-radius: 8px;
		background: transparent;
		color: var(--color-text-secondary);
		font: inherit;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.btn:hover {
		background: var(--chip-bg);
		color: var(--color-text-primary);
	}

	.btn.primary,
	.btn.primary:hover {
		background: var(--color-accent);
		color: var(--color-accent-contrast);
		font-weight: 600;
	}

	.btn.primary:hover {
		filter: brightness(1.08);
	}
</style>
