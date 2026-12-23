<script lang="ts">
	import { untrack } from 'svelte';
	import { Calendar, ChevronDown } from '@lucide/svelte';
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
	const STEP = 44;
	const EDGE = 44;

	const clock = new DayClock();
	const today = $derived(clock.today);
	const selected = $derived(parseDay(face.config.selected_day) ?? today);
	const onToday = $derived(sameDay(selected, today));

	let stripStart = $state(untrack(() => windowStartFor(selected, today)));
	const days = $derived(Array.from({ length: WINDOW_DAYS }, (_, i) => addDays(stripStart, i)));

	let stripEl: HTMLElement | null = $state(null);
	let stripW = $state(0);
	let scrollX = $state(0);

	const presentX = $derived(daysBetween(stripStart, today) * STEP - stripW);
	const atPresent = $derived(stripW === 0 || Math.abs(scrollX - presentX) < STEP);
	const shownWeekday = $derived(selected.toLocaleDateString(undefined, { weekday: 'short' }));
	const shownDate = $derived(
		selected.toLocaleDateString(undefined, {
			month: 'short',
			day: 'numeric',
			year: selected.getFullYear() === today.getFullYear() ? undefined : 'numeric'
		})
	);

	const selectedX = $derived(daysBetween(stripStart, selected) * STEP);
	const away = $derived(
		stripW > 0 &&
			(onToday ? !atPresent : selectedX + STEP <= scrollX || selectedX >= scrollX + stripW)
	);
	const viewed = $derived.by(() => {
		const d = addDays(stripStart, Math.floor((scrollX + stripW / 2) / STEP));
		const sameYear = d.getFullYear() === today.getFullYear();
		return d.toLocaleDateString(
			undefined,
			sameYear ? { month: 'long' } : { month: 'short', year: 'numeric' }
		);
	});

	const cutOff = $derived(Math.abs(scrollX - presentX) % STEP);
	const fadeEnd = $derived(Math.min(28, Math.min(cutOff, STEP - cutOff) * 2.5));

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
		const el = stripEl;
		if (!el) return;
		stopGlide();
		goal = wheeled = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, left));
		at = smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? el.scrollLeft : goal;
		glide();
	}

	function reveal(d: Date, smooth: boolean) {
		const el = stripEl;
		if (!el) return;
		const at = daysBetween(stripStart, d) * STEP;
		const fromPresent = daysBetween(d, today);
		if (fromPresent >= 0 && at >= presentX + EDGE) return scrollTo(presentX, smooth);
		if (at >= el.scrollLeft + EDGE && at + STEP <= el.scrollLeft + el.clientWidth - EDGE) return;
		scrollTo(wholeDay(at + STEP / 2 - el.clientWidth / 2), smooth);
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
	$effect(() => {
		const w = stripW;
		if (stripEl && lastW && w && w !== lastW) {
			const by = lastW - w;
			stripEl.scrollLeft += by;
			at += by;
			goal += by;
			wheeled += by;
		}
		lastW = w;
	});

	let lastToday: Date | null = null;
	$effect(() => {
		const t = today;
		untrack(() => {
			if (lastToday && !sameDay(lastToday, t)) requestAnimationFrame(() => reveal(selected, true));
			lastToday = t;
		});
	});

	const GLIDE_MS = 70;
	const NOTCH_PX = 40;
	let settle: ReturnType<typeof setTimeout>;
	let gliding = 0;
	let at = 0;
	let goal = 0;
	let wheeled = 0;

	function wholeDay(x: number): number {
		const offset = presentX % STEP;
		return Math.round((x - offset) / STEP) * STEP + offset;
	}

	function stopGlide() {
		clearTimeout(settle);
		cancelAnimationFrame(gliding);
		gliding = 0;
	}

	function glide() {
		if (gliding) return;
		let last = performance.now();
		const tick = (now: number) => {
			if (!stripEl) return stopGlide();
			at += (goal - at) * (1 - Math.exp(-Math.max(0, now - last) / GLIDE_MS));
			last = now;
			const done = Math.abs(goal - at) < 0.4;
			if (done) at = goal;
			stripEl.scrollLeft = at;
			gliding = done ? 0 : requestAnimationFrame(tick);
		};
		gliding = requestAnimationFrame(tick);
	}

	function onWheel(e: WheelEvent) {
		const el = stripEl;
		if (!el) return;
		e.preventDefault();
		e.stopPropagation();
		const by = (e.deltaY + e.deltaX) * (e.deltaMode === 1 ? 33 : 1);
		clearTimeout(settle);
		if (!gliding) {
			at = el.scrollLeft;
			if (Math.abs(at - goal) > 1) wheeled = at;
		}
		wheeled = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, wheeled + by));
		const notch = Math.abs(by) >= NOTCH_PX;
		goal = notch ? wholeDay(wheeled) : wheeled;
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) at = goal;
		glide();
		if (!notch)
			settle = setTimeout(() => {
				goal = wheeled = wholeDay(wheeled);
				glide();
			}, 160);
	}

	$effect(() => stopGlide);

	function snap() {
		if (stripEl) scrollTo(wholeDay(stripEl.scrollLeft), true);
	}

	let dragging = $state(false);
	let dragged = false;
	function onDrag(e: PointerEvent) {
		const el = stripEl;
		if (!el || e.button !== 0) return;
		stopGlide();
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

	let todayEl: HTMLElement | null = $state(null);
	function onKey(e: KeyboardEvent) {
		const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
		if (by === undefined && e.key !== 'Home') return;
		e.preventDefault();
		const d = by === undefined ? today : addDays(selected, by);
		select(d);
		requestAnimationFrame(() => {
			const el = onToday ? todayEl : stripEl?.querySelector<HTMLElement>('.day.selected');
			el?.focus({ preventScroll: true });
		});
	}

	function backToToday() {
		const start = windowStartFor(today, today);
		const near = sameDay(start, stripStart);
		select(today);
		stripStart = start;
		requestAnimationFrame(() => scrollTo(presentX, near));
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
		<span class="shown" class:away>
			<span class="date"><b>{shownWeekday}</b> {shownDate}</span>
			<span class="viewed" aria-hidden={!away}>{viewed}</span>
		</span>
		<ChevronDown size={13} strokeWidth={2} />
	</button>
	<div
		class="days"
		style:--fade-end="{fadeEnd}px"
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
		<div class="track" style:width="{WINDOW_DAYS * STEP}px">
			{#key stripStart.getTime()}
				<span
					class="marker"
					style:transform="translateX({daysBetween(stripStart, selected) * STEP +
						(STEP - CELL) / 2}px)"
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
					style:left="{i * STEP + (STEP - CELL) / 2}px"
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
		class="now"
		class:selected={onToday && atPresent}
		type="button"
		title={dayTitle(today)}
		aria-pressed={onToday}
		bind:this={todayEl}
		onclick={backToToday}
		onkeydown={onKey}
	>
		Today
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
		height: 40px;
		padding: 0 12px 0 16px;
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
		white-space: nowrap;
		color: var(--color-ui-muted);
		font-variant-numeric: tabular-nums;
	}

	.shown {
		position: relative;
	}

	.date,
	.viewed {
		transition: opacity 120ms ease;
	}

	.viewed {
		position: absolute;
		left: 0;
		opacity: 0;
	}

	.away .date {
		opacity: 0;
	}

	.away .viewed {
		opacity: 1;
	}

	.month .viewed {
		font-weight: 500;
		color: var(--color-text-primary);
	}

	.month b {
		margin-right: 4px;
		font-weight: 500;
		color: var(--color-text-primary);
	}

	.month :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.month:hover {
		background: var(--chip-bg-hover);
	}

	.days {
		flex: 1;
		min-width: 0;
		height: 40px;
		overflow-x: auto;
		overflow-y: hidden;
		scrollbar-width: none;
		outline: none;
		touch-action: none;
		user-select: none;
		-webkit-mask-image: linear-gradient(
			to right,
			transparent,
			#000 28px,
			#000 calc(100% - var(--fade-end)),
			transparent
		);
		mask-image: linear-gradient(
			to right,
			transparent,
			#000 28px,
			#000 calc(100% - var(--fade-end)),
			transparent
		);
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

	.day.first::before {
		content: '';
		position: absolute;
		top: 9px;
		left: -4px;
		width: 1px;
		height: 18px;
		background: color-mix(in srgb, var(--color-text-primary) 16%, transparent);
		pointer-events: none;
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

	.now {
		flex: none;
		height: 36px;
		margin-right: 2px;
		padding: 0 15px;
		border: none;
		border-radius: 18px;
		outline: none;
		background: color-mix(in srgb, var(--color-accent) 20%, transparent);
		font: inherit;
		font-size: 13.5px;
		font-weight: 600;
		color: var(--color-accent);
		cursor: pointer;
		transition:
			background-color 160ms ease,
			color 160ms ease;
	}

	.now:hover {
		background: color-mix(in srgb, var(--color-accent) 30%, transparent);
	}

	.now.selected {
		background: var(--color-accent);
		color: var(--color-accent-contrast);
	}

	.now:focus-visible {
		box-shadow: inset 0 0 0 2px var(--color-text-primary);
	}

	@media (prefers-reduced-motion: reduce) {
		.marker,
		.now {
			transition: none;
		}
	}
</style>
