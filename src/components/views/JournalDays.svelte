<script lang="ts">
	import { untrack } from 'svelte';
	import { Calendar, ChevronDown, Undo2 } from '@lucide/svelte';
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

	let {
		face,
		hasEntry,
		solid = false
	}: { face: ViewFace; hasEntry: (d: Date) => boolean; solid?: boolean } = $props();

	const CELL = 36;
	const EDGE = 44;

	const clock = new DayClock();
	const today = $derived(clock.today);
	const selected = $derived(parseDay(face.config.selected_day) ?? today);

	let stripStart = $state(untrack(() => windowStartFor(selected, today)));
	const days = $derived(Array.from({ length: WINDOW_DAYS }, (_, i) => addDays(stripStart, i)));

	let stripEl: HTMLElement | null = $state(null);
	let stripW = $state(0);
	const step = $derived(stripW ? stripW / Math.max(1, Math.floor(stripW / 43)) : 43);
	let scrollX = $state(0);

	const presentX = $derived((daysBetween(stripStart, today) + 2) * step - stripW);
	const atPresent = $derived(stripW === 0 || Math.abs(scrollX - presentX) < step);
	const middleDay = $derived(
		addDays(stripStart, Math.max(0, Math.floor((scrollX + stripW / 2) / step)))
	);
	const month = $derived.by(() => {
		const thisYear = middleDay.getFullYear() === today.getFullYear();
		return middleDay.toLocaleDateString(
			undefined,
			thisYear ? { month: 'long' } : { month: 'short', year: 'numeric' }
		);
	});

	function weekday(d: Date): string {
		if (d.getDate() === 1) return d.toLocaleDateString(undefined, { month: 'short' });
		return d.toLocaleDateString(undefined, { weekday: 'short' });
	}

	function dayTitle(d: Date): string {
		return d.toLocaleDateString(undefined, {
			weekday: 'long',
			month: 'long',
			day: 'numeric',
			year: 'numeric'
		});
	}

	function scrollTo(left: number, smooth: boolean) {
		const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
		stripEl?.scrollTo({ left, behavior: smooth && !calm ? 'smooth' : 'instant' });
	}

	function reveal(d: Date, smooth: boolean) {
		const el = stripEl;
		if (!el) return;
		const at = daysBetween(stripStart, d) * step;
		const fromPresent = daysBetween(d, today);
		if (fromPresent >= -1 && at >= presentX + EDGE) return scrollTo(presentX, smooth);
		if (at >= el.scrollLeft + EDGE && at + step <= el.scrollLeft + el.clientWidth - EDGE) return;
		scrollTo(Math.round((at + step / 2 - el.clientWidth / 2) / step) * step, smooth);
	}

	let shown = false;
	$effect(() => {
		const d = selected;
		if (!stripEl || !stripW) return;
		untrack(() => {
			const at = daysBetween(stripStart, d);
			const outside = at < 0 || at >= WINDOW_DAYS;
			if (outside) stripStart = windowStartFor(d, today);
			const smooth = shown && !outside;
			shown = true;
			requestAnimationFrame(() => reveal(d, smooth));
		});
	});

	let lastW = 0;
	let lastStep = 0;
	$effect(() => {
		const w = stripW;
		const s = step;
		if (stripEl && lastW && w && w !== lastW) {
			const el = stripEl;
			const end = ((el.scrollLeft + lastW) / lastStep) * s;
			requestAnimationFrame(() => (el.scrollLeft = end - w));
		}
		lastW = w;
		lastStep = s;
	});

	let lastToday: Date | null = null;
	$effect(() => {
		const t = today;
		untrack(() => {
			if (lastToday && !sameDay(lastToday, t)) requestAnimationFrame(() => reveal(selected, true));
			lastToday = t;
		});
	});

	let settle: ReturnType<typeof setTimeout>;
	function onWheel(e: WheelEvent) {
		if (!stripEl) return;
		e.preventDefault();
		e.stopPropagation();
		stripEl.scrollLeft += e.deltaY + e.deltaX;
		clearTimeout(settle);
		settle = setTimeout(snap, 160);
	}

	$effect(() => () => clearTimeout(settle));

	function snap() {
		if (!stripEl) return;
		const offset = presentX % step;
		scrollTo(Math.round((stripEl.scrollLeft - offset) / step) * step + offset, true);
	}

	let dragging = $state(false);
	let dragged = false;
	function onDrag(e: PointerEvent) {
		const el = stripEl;
		if (!el || e.button !== 0) return;
		dragged = false;
		const startX = e.clientX;
		const startScroll = el.scrollLeft;
		const move = (ev: PointerEvent) => {
			const dx = ev.clientX - startX;
			if (Math.abs(dx) > 3) dragged = dragging = true;
			if (dragged) el.scrollLeft = startScroll - dx;
		};
		const up = () => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', up);
			dragging = false;
			if (dragged) snap();
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', up);
	}

	function select(d: Date) {
		face.config.selected_day = isoDay(d);
	}

	function pick(d: Date) {
		if (!dragged) select(d);
	}

	function onKey(e: KeyboardEvent) {
		const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
		if (by === undefined && e.key !== 'Home') return;
		e.preventDefault();
		const d = by === undefined ? today : addDays(selected, by);
		select(d);
		requestAnimationFrame(() =>
			stripEl?.querySelector<HTMLElement>('.day.selected')?.focus({ preventScroll: true })
		);
	}

	function backToToday() {
		select(today);
		stripStart = windowStartFor(today, today);
		requestAnimationFrame(() => scrollTo(presentX, true));
	}

	let jumpOpen = $state(false);
	let jumpAnchor: HTMLElement | null = $state(null);

	function onJump(v: string | null) {
		const d = parseDay(v?.slice(0, 10));
		if (d) select(d);
	}
</script>

<div class="day-bar" class:solid>
	<button
		class="month"
		type="button"
		title="Jump to a date"
		bind:this={jumpAnchor}
		onclick={() => (jumpOpen = !jumpOpen)}
	>
		<Calendar size={16} strokeWidth={1.75} />
		<span>{month}</span>
		<ChevronDown size={13} strokeWidth={2} />
	</button>
	<div
		class="days"
		class:away={!atPresent}
		class:dragging
		role="toolbar"
		aria-label="Days"
		tabindex="-1"
		bind:this={stripEl}
		bind:clientWidth={stripW}
		onpointerdown={onDrag}
		onwheel={onWheel}
		onscroll={() => (scrollX = stripEl?.scrollLeft ?? 0)}
		onkeydown={onKey}
	>
		<div class="track" style:width="{WINDOW_DAYS * step}px">
			{#key stripStart.getTime()}
				<span
					class="marker"
					style:transform="translateX({daysBetween(stripStart, selected) * step +
						(step - CELL) / 2}px)"
				></span>
			{/key}
			{#each days as d, i (d.getTime())}
				{@const on = sameDay(d, selected)}
				<button
					class="day"
					class:selected={on}
					class:today={sameDay(d, today)}
					class:future={d > today}
					class:first={d.getDate() === 1}
					class:written={hasEntry(d)}
					type="button"
					tabindex={on ? 0 : -1}
					aria-pressed={on}
					style:left="{i * step + (step - CELL) / 2}px"
					title={dayTitle(d)}
					onclick={() => pick(d)}
				>
					<span class="weekday">{weekday(d)}</span>
					<span class="number">{d.getDate()}</span>
				</button>
			{/each}
		</div>
	</div>
	<button
		class="back"
		class:show={!atPresent}
		type="button"
		title="Back to today"
		aria-label="Back to today"
		tabindex={atPresent ? -1 : 0}
		onclick={backToToday}
	>
		<Undo2 size={16} strokeWidth={1.75} />
	</button>
</div>

<DateValueEditor
	bind:open={jumpOpen}
	anchor={jumpAnchor}
	value={isoDay(selected)}
	allowTime={false}
	clearable={false}
	onChange={onJump}
/>

<style>
	.day-bar {
		--box-bg: var(--chip-bg);
		position: relative;
		display: flex;
		align-items: center;
		gap: 4px;
		box-sizing: border-box;
		height: 44px;
		padding: 2px;
		border-radius: 22px;
		background: var(--box-bg);
		font-family: var(--font-ui);
		transition: box-shadow 140ms ease;
	}

	:global(:root[data-theme-type='light']) .day-bar {
		--box-bg: var(--chip-bg-hover);
	}

	.day-bar.solid {
		background: linear-gradient(var(--box-bg), var(--box-bg)) var(--color-surface);
		box-shadow: var(--menu-shadow);
	}

	@media (prefers-reduced-motion: no-preference) {
		.month,
		.days {
			animation: arrive 160ms ease-out;
		}
	}

	@keyframes arrive {
		from {
			opacity: 0;
		}
	}

	.month {
		display: flex;
		align-items: center;
		gap: 8px;
		flex: none;
		width: 156px;
		height: 40px;
		padding: 0 10px 0 16px;
		border: none;
		border-radius: 20px;
		background: transparent;
		font: inherit;
		font-size: 15px;
		color: var(--color-text-primary);
		cursor: pointer;
		transition: background-color 120ms ease;
	}

	.month span {
		flex: 1;
		text-align: left;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.month :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.month:hover {
		background: var(--chip-bg-hover);
	}

	.days {
		--fade-end: 0px;
		flex: 1;
		min-width: 0;
		height: 40px;
		overflow-x: auto;
		overflow-y: hidden;
		scrollbar-width: none;
		border-radius: 0 20px 20px 0;
		outline: none;
		touch-action: none;
		user-select: none;
		-webkit-mask-image: linear-gradient(
			to right,
			transparent,
			#000 8px,
			#000 calc(100% - var(--fade-end) * 2),
			transparent calc(100% - var(--fade-end))
		);
		mask-image: linear-gradient(
			to right,
			transparent,
			#000 8px,
			#000 calc(100% - var(--fade-end) * 2),
			transparent calc(100% - var(--fade-end))
		);
	}

	.days.away {
		--fade-end: 40px;
	}

	.days::-webkit-scrollbar {
		display: none;
	}

	.track {
		position: relative;
		height: 40px;
	}

	.marker {
		position: absolute;
		top: 2px;
		left: 0;
		width: 36px;
		height: 36px;
		border-radius: 50%;
		background: var(--color-accent);
		transition: transform 240ms cubic-bezier(0.2, 0.8, 0.2, 1);
	}

	.day {
		position: absolute;
		top: 2px;
		display: flex;
		flex-direction: column;
		align-items: center;
		width: 36px;
		height: 36px;
		padding: 5px 0 0;
		border: none;
		border-radius: 50%;
		outline: none;
		background: transparent;
		font: inherit;
		color: var(--color-text-primary);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 160ms ease;
	}

	.dragging .day {
		cursor: grabbing;
	}

	.weekday {
		font-size: 9px;
		line-height: 10px;
		color: var(--color-ui-muted);
		transition: color 160ms ease;
	}

	.number {
		font-size: 14px;
		line-height: 16px;
		color: var(--color-ui-muted);
		transition: color 160ms ease;
		font-variant-numeric: tabular-nums;
	}

	.day.first .weekday {
		font-weight: 600;
		color: var(--color-text-primary);
	}

	.day.written .number {
		font-weight: 500;
		color: var(--color-text-primary);
	}

	.day.future:not(.written) .number {
		opacity: 0.6;
	}

	.day.today:not(.selected) .number {
		font-weight: 600;
		color: var(--color-accent);
	}

	.day:not(.selected):hover {
		background: var(--chip-bg-hover);
	}

	.day.selected,
	.day.selected .weekday,
	.day.selected .number {
		color: var(--color-accent-contrast);
	}

	.day.selected .number {
		font-weight: 600;
	}

	.day:focus-visible {
		box-shadow: inset 0 0 0 2px var(--color-text-primary);
	}

	.back {
		position: absolute;
		top: 6px;
		right: 6px;
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		padding: 0;
		border: none;
		border-radius: 50%;
		background: transparent;
		color: var(--color-ui-muted);
		opacity: 0;
		scale: 0.8;
		pointer-events: none;
		cursor: pointer;
		transition:
			opacity 140ms ease,
			scale 140ms ease,
			background-color 120ms ease;
	}

	.back.show {
		opacity: 1;
		scale: 1;
		pointer-events: auto;
	}

	.back:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	@media (prefers-reduced-motion: reduce) {
		.marker,
		.back {
			transition: none;
		}
	}
</style>
