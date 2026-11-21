<script lang="ts">
	import { untrack } from 'svelte';
	import { CalendarDays, ChevronDown, Undo2 } from '@lucide/svelte';
	import type { ViewFace } from '#lib/models/View.svelte.js';
	import {
		DayClock,
		WINDOW_DAYS,
		addDays,
		daysBetween,
		isoDay,
		parseDay,
		sameDay,
		windowStartFor
	} from '#lib/views/journalDays.svelte.js';
	import DateValueEditor from './editors/DateValueEditor.svelte';

	let { face, collapsed = false }: { face: ViewFace; collapsed?: boolean } = $props();

	const SNAP_PX = 24;

	const clock = new DayClock();
	const today = $derived(clock.today);
	const yesterday = $derived(addDays(today, -1));
	const tomorrow = $derived(addDays(today, 1));
	const selected = $derived(parseDay(face.config.selected_day) ?? today);

	function dayLabel(d: Date): string {
		if (sameDay(d, today)) return 'Today';
		if (d.getDate() === 1)
			return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
		return String(d.getDate());
	}

	function dayTitle(d: Date): string {
		return d.toLocaleDateString(undefined, {
			weekday: 'long',
			month: 'long',
			day: 'numeric',
			year: 'numeric'
		});
	}

	const selectedLabel = $derived.by(() => {
		if (sameDay(selected, today)) return 'Today';
		if (sameDay(selected, yesterday)) return 'Yesterday';
		if (sameDay(selected, tomorrow)) return 'Tomorrow';
		return selected.toLocaleDateString(undefined, {
			weekday: 'short',
			month: 'short',
			day: 'numeric',
			year: selected.getFullYear() === today.getFullYear() ? undefined : 'numeric'
		});
	});

	let stripStart = $state(untrack(() => windowStartFor(selected, today)));
	const stripDays = $derived.by(() => {
		const out: Date[] = [];
		for (let i = 0; i < WINDOW_DAYS; i++) out.push(addDays(stripStart, i));
		return out;
	});

	function cellOf(d: Date): HTMLElement | undefined {
		return stripEl?.children[daysBetween(stripStart, d)] as HTMLElement | undefined;
	}

	let stripEl: HTMLElement | null = $state(null);
	let stripW = $state(0);
	let stripAtPresent = $state(true);

	function presentDelta(): number | null {
		const cell = cellOf(tomorrow);
		if (!stripEl || !cell) return null;
		return cell.getBoundingClientRect().right - stripEl.getBoundingClientRect().right;
	}

	function snapStrip(force = false) {
		const cell = cellOf(tomorrow);
		if (!stripEl || !cell) return;
		const rect = cell.getBoundingClientRect();
		const delta = rect.right - stripEl.getBoundingClientRect().right;
		if (delta === 0) return;
		if (!force && (delta < -SNAP_PX || delta > rect.width / 2)) return;
		stripEl.scrollTo({ left: stripEl.scrollLeft + delta, behavior: 'smooth' });
	}

	let snapTimer: ReturnType<typeof setTimeout>;
	function stripWheel(e: WheelEvent) {
		if (!stripEl) return;
		e.preventDefault();
		e.stopPropagation();
		stripEl.scrollLeft += e.deltaY + e.deltaX;
		clearTimeout(snapTimer);
		snapTimer = setTimeout(snapStrip, 150);
	}

	function stripScroll() {
		const delta = presentDelta();
		stripAtPresent = delta != null && Math.abs(delta) < 2;
	}

	let prevStripW = 0;
	$effect(() => {
		const w = stripW;
		const el = stripEl;
		if (el && prevStripW > 0 && w > 0 && w !== prevStripW) el.scrollLeft += prevStripW - w;
		prevStripW = w;
	});

	let dragMoved = false;
	function dragScroll(e: PointerEvent) {
		const el = stripEl;
		if (!el || e.button !== 0) return;
		dragMoved = false;
		const baseX = e.clientX;
		const baseScroll = el.scrollLeft;
		function move(ev: PointerEvent) {
			const dx = ev.clientX - baseX;
			if (Math.abs(dx) > 3) dragMoved = true;
			el!.scrollLeft = baseScroll - dx;
		}
		function up() {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			snapStrip();
		}
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
	}

	function scrollStripTo(d: Date) {
		const el = stripEl;
		if (!el) return;
		const pin = d.getTime() >= today.getTime() && d.getTime() <= tomorrow.getTime();
		requestAnimationFrame(() => {
			if (pin) {
				const delta = presentDelta();
				el.scrollLeft = delta == null ? el.scrollWidth : el.scrollLeft + delta;
				return;
			}
			const cell = cellOf(d);
			if (cell) el.scrollLeft = cell.offsetLeft + cell.offsetWidth / 2 - el.clientWidth / 2;
		});
	}

	let picked = false;
	$effect(() => {
		const d = selected;
		if (!stripEl) return;
		untrack(() => {
			if (picked) {
				picked = false;
				return;
			}
			if (daysBetween(stripStart, d) < 0 || daysBetween(stripStart, d) >= WINDOW_DAYS)
				stripStart = windowStartFor(d, today);
			scrollStripTo(d);
		});
	});

	let lastToday: Date | null = null;
	$effect(() => {
		const t = today;
		untrack(() => {
			if (lastToday && !sameDay(lastToday, t) && stripAtPresent) scrollStripTo(t);
			lastToday = t;
		});
	});

	function pick(d: Date) {
		if (dragMoved) return;
		picked = !sameDay(d, selected);
		face.config.selected_day = isoDay(d);
		if (sameDay(d, today)) snapStrip(true);
	}

	const atPresent = $derived(sameDay(selected, today) && stripAtPresent);

	function returnToPresent() {
		face.config.selected_day = isoDay(today);
		stripStart = windowStartFor(today, today);
		scrollStripTo(today);
	}

	let jumpOpen = $state(false);
	let jumpAnchor: HTMLElement | null = $state(null);

	function openJump(e: MouseEvent) {
		jumpAnchor = e.currentTarget as HTMLElement;
		jumpOpen = !jumpOpen;
	}

	function onJump(v: string | null) {
		const d = parseDay(v?.slice(0, 10));
		if (d) face.config.selected_day = isoDay(d);
	}
</script>

{#if collapsed}
	<button class="day-drop" type="button" title={dayTitle(selected)} onclick={openJump}>
		<CalendarDays size={14} strokeWidth={1.75} />
		<span>{selectedLabel}</span>
		<ChevronDown size={13} strokeWidth={2} />
	</button>
{:else}
	<div class="day-pill">
		<button
			class="pill-btn"
			type="button"
			aria-label="Jump to date"
			title="Jump to date"
			onclick={openJump}
		>
			<CalendarDays size={14} strokeWidth={1.75} />
		</button>
		<div
			class="days"
			class:away={!atPresent}
			bind:this={stripEl}
			bind:clientWidth={stripW}
			onpointerdown={dragScroll}
			onwheel={stripWheel}
			onscroll={stripScroll}
			role="presentation"
		>
			{#each stripDays as d (d.getTime())}
				<button
					class="day"
					class:selected={sameDay(d, selected)}
					class:today={sameDay(d, today)}
					type="button"
					title={dayTitle(d)}
					onclick={() => pick(d)}
				>
					{dayLabel(d)}
				</button>
			{/each}
		</div>
		{#if !atPresent}
			<button
				class="pill-btn back"
				type="button"
				aria-label="Back to today"
				title="Back to today"
				onclick={returnToPresent}
			>
				<Undo2 size={14} strokeWidth={1.75} />
			</button>
		{/if}
	</div>
{/if}

<DateValueEditor
	bind:open={jumpOpen}
	anchor={jumpAnchor}
	value={isoDay(selected)}
	allowTime={false}
	clearable={false}
	onChange={onJump}
/>

<style>
	.day-pill {
		position: relative;
		display: flex;
		align-items: center;
		gap: 2px;
		flex: 0.35 1 220px;
		max-width: 300px;
		min-width: 160px;
		height: 32px;
		padding: 0 3px;
		border-radius: 8px;
		background: var(--chip-bg);
	}

	.pill-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex: none;
		width: 26px;
		height: 26px;
		padding: 0;
		border: none;
		border-radius: 5px;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.pill-btn.back {
		position: absolute;
		top: 0;
		right: 0;
		z-index: 1;
		width: 30px;
		height: 100%;
		border-radius: 0 8px 8px 0;
	}

	.pill-btn:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.days {
		position: relative;
		display: flex;
		align-items: center;
		gap: 2px;
		flex: 1;
		min-width: 0;
		--fade-from: 12px;
		--fade-to: 0px;
		height: 100%;
		overflow-x: auto;
		scrollbar-width: none;
		touch-action: none;
		user-select: none;
		-webkit-mask-image: linear-gradient(
			to right,
			transparent,
			#000 12px,
			#000 calc(100% - var(--fade-from)),
			transparent calc(100% - var(--fade-to))
		);
		mask-image: linear-gradient(
			to right,
			transparent,
			#000 12px,
			#000 calc(100% - var(--fade-from)),
			transparent calc(100% - var(--fade-to))
		);
	}

	.days.away {
		--fade-from: 40px;
		--fade-to: 27px;
	}

	.days::-webkit-scrollbar {
		display: none;
	}

	.day {
		flex: none;
		min-width: 28px;
		height: 26px;
		padding: 0 6px;
		border: none;
		border-radius: 5px;
		background: transparent;
		color: var(--color-text-secondary);
		font-family: var(--font-ui);
		font-size: 13px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		cursor: pointer;
	}

	.day.today {
		padding: 0 10px;
		color: var(--color-text-primary);
		font-weight: 500;
	}

	.day.selected {
		background: var(--color-accent);
		color: var(--color-accent-contrast);
	}

	.day:not(.selected):hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.day-drop {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex: none;
		height: 32px;
		padding: 0 10px;
		border: none;
		border-radius: 8px;
		background: var(--chip-bg);
		color: var(--color-text-primary);
		font-family: var(--font-ui);
		font-size: 13px;
		white-space: nowrap;
		cursor: pointer;
		transition: background-color 120ms ease;
	}

	.day-drop:hover {
		background: var(--chip-bg-hover);
	}

	.day-drop :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}
</style>
