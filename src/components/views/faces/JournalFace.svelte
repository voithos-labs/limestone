<script lang="ts">
	import catAsleep from '#assets/art/cat-asleep.txt?raw';
	import { tick, untrack } from 'svelte';
	import type View from '#lib/models/View.svelte.js';
	import { ViewFace, type FilterNode } from '#lib/models/View.svelte.js';
	import type { TabState } from '#lib/models/EditorState.svelte.js';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import { rawStatefulValue } from '#lib/views/fieldValue.js';
	import { wallClockToMs } from '#lib/views/dateFormat.js';
	import type { DocPicker } from '#lib/views/project.svelte.js';
	import { portal } from '#lib/util/dom.js';
	import JournalDays from '../JournalDays.svelte';
	import DocFace from './DocFace.svelte';
	import ListFace from './ListFace.svelte';
	import MasonryFace from './MasonryFace.svelte';
	import { onSourceReconciled } from '#lib/models/Source.js';
	import { ChevronLeft, ChevronRight } from '@lucide/svelte';
	import {
		DayClock,
		WINDOW_DAYS,
		addDays,
		daysBetween,
		fullDate,
		isoDay,
		parseDay,
		sameDay,
		startOfDay,
		windowStartFor
	} from '#lib/views/journalDays.svelte.js';

	let {
		view,
		face,
		flow = false,
		covered = false,
		lifted = false,
		dayBox = null,
		onOpenRow,
		createSignal = 0,
		docPicker,
		tab,
		editor,
		settings,
		findBarAnchor,
		dockTarget
	}: {
		view: View;
		face: ViewFace;
		flow?: boolean;
		covered?: boolean;
		lifted?: boolean;
		dayBox?: HTMLElement | null;
		onOpenRow?: (rowId: string, newTab?: boolean | 'side') => void;
		createSignal?: number;
		docPicker?: DocPicker;
		tab?: TabState;
		editor?: EditorState;
		settings: SettingsState;
		/** The page's own box for the find bar, passed on to a day's entry. */
		findBarAnchor?: HTMLElement | null;
		dockTarget?: HTMLElement | null;
	} = $props();

	function dayKey(d: Date): string {
		return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
	}

	const clock = new DayClock();
	const today = $derived(clock.today);
	const tomorrow = $derived(addDays(today, 1));
	const selected = $derived(parseDay(face.config.selected_day) ?? today);

	function selectDay(d: Date) {
		face.config.selected_day = isoDay(d);
	}

	function stepLabel(d: Date): string {
		if (sameDay(d, today)) return 'Today';
		return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });
	}

	let rows = $state<any[]>([]);

	const dateFieldKey = $derived((face.config.date_field as string) ?? 'created_at');

	// The one place the journal's date field is resolved. The day strip and the SQL day
	// scope MUST agree on it, so they both read this: a config pointing at a deleted
	// field falls back to created_at here, once, rather than in each of them.
	const dateField = $derived(
		(dateFieldKey === 'created_at' || dateFieldKey === 'updated_at'
			? view.fields.find((f) => f.type === dateFieldKey)
			: view.fields.find((f) => f.id === dateFieldKey)) ??
			view.fields.find((f) => f.type === 'created_at')
	);

	function rowDate(r: any): Date | null {
		const field = dateField;
		if (!field) return null;
		let raw: unknown;
		if (field.type === 'created_at') raw = r.created_at;
		else if (field.type === 'updated_at') raw = r.updated_at;
		else raw = rawStatefulValue(r, field);
		if (raw == null || raw === '') return null;
		// A date-only string ("2026-07-13") parses as UTC via `new Date`, which lands on
		// the previous day west of UTC and disagrees with the SQL day scope. wallClockToMs
		// reads it as local, matching how the filter compiles it.
		const ms = wallClockToMs(raw);
		if (ms === null) return null;
		const d = new Date(ms);
		return isNaN(d.getTime()) ? null : startOfDay(d);
	}

	// The rows only say which days have entries. The body face runs its own scoped query
	// for the selected day.
	async function loadRows() {
		const perfT0 = performance.now();
		try {
			const scope: FilterNode | null = dateField
				? {
						op: 'and',
						children: [
							face.additive_filter,
							{ field_id: dateField.id, op: 'on_or_after', value: isoDay(stripStart) }
						]
					}
				: null;
			rows = await view.getMembers(scope ? { scope, limit: 5000 } : { face, limit: 5000 });
			const perfQuery = performance.now();
			requestAnimationFrame(() =>
				requestAnimationFrame(() => {
					console.log(
						`[perf] JournalFace load: query ${(perfQuery - perfT0).toFixed(1)}ms, render ${(performance.now() - perfQuery).toFixed(1)}ms, rows ${rows.length}`
					);
				})
			);
		} catch (e) {
			console.error('journal load failed', e);
		}
	}

	$effect(() => {
		loadRows();
	});

	$effect(() => onSourceReconciled(() => loadRows()));

	const entries = $derived.by(() => {
		const set = new Set<string>();
		for (const r of rows) {
			const d = rowDate(r);
			if (d) set.add(dayKey(d));
		}
		return set;
	});

	// ── Compound body (doc / table / grid) ────────────────────────────────────
	// A journal is only ever the day navigator around a nested face. Its scope (the
	// journal's own filters AND the selected day) is passed down as a value.
	const bodyFace = $derived(face.body);

	const bodyScope = $derived.by((): FilterNode => {
		const children: FilterNode[] = [face.additive_filter];
		// date-only bounds compare correctly both as ms (created_at/updated_at) and
		// as wall-clock strings (stateful date fields)
		if (dateField) {
			children.push({
				op: 'and',
				children: [
					{ field_id: dateField.id, op: 'on_or_after', value: isoDay(selected) },
					{ field_id: dateField.id, op: 'before', value: isoDay(addDays(selected, 1)) }
				]
			});
		}
		return { op: 'and', children };
	});

	const showActivity = $derived(face.config.show_activity === true);

	// ── Search: the navigator steps aside for a flat list of hits across every day; picking
	// one jumps the journal to that day and clears the search ──────────────────────────
	const searching = $derived(!!(view.state.search as string | undefined)?.trim());
	const searchFace = ViewFace.create('list');
	$effect(() => {
		const byType = (t: string) => view.fields.find((f) => f.type === t)?.id ?? '';
		const titleId = byType('title');
		const tagsId = byType('tags');
		searchFace.display_field_ids = [titleId, tagsId, dateField?.id ?? ''].filter(Boolean);
		searchFace.config.right = [tagsId, dateField?.id ?? ''].filter(Boolean);
		searchFace.additive_filter = face.additive_filter;
		searchFace.sort = dateField ? [{ field_id: dateField.id, direction: 'desc' }] : [];
		searchFace.config.keep_sort = true;
	});

	async function jumpToHit(id: string, newTab?: boolean | 'side') {
		if (newTab) {
			onOpenRow?.(id, newTab);
			return;
		}
		let d: Date | null = null;
		try {
			const [r] = await view.getMembers({ face: searchFace, ids_in: [id] });
			d = r ? rowDate(r) : null;
		} catch (e) {
			console.error('journal jump failed', e);
		}
		view.state.search = '';
		await tick();
		if (d) selectDay(d);
		else if (sparkEl) sparkEl.scrollLeft = sparkEl.scrollWidth;
		docPicker?.pick(id);
	}
	const SPARK_CELL = 8;
	const SPARK_GAP = 3;
	const SPARK_STEP = SPARK_CELL + SPARK_GAP;

	let stripStart = $state(untrack(() => windowStartFor(selected, today)));
	const stripEnd = $derived(addDays(stripStart, WINDOW_DAYS - 1));
	const todayIndex = $derived(daysBetween(stripStart, today));
	const todayInWindow = $derived(todayIndex >= 0 && todayIndex < WINDOW_DAYS);

	function inWindow(d: Date): boolean {
		return d.getTime() >= stripStart.getTime() && d.getTime() <= stripEnd.getTime();
	}

	const sparkEnd = $derived(todayInWindow ? tomorrow : stripEnd);
	const sparkDayCount = $derived(
		Math.round((sparkEnd.getTime() - stripStart.getTime()) / 86400000) + 1
	);
	const sparkContentW = $derived(sparkDayCount * SPARK_CELL + (sparkDayCount - 1) * SPARK_GAP);

	const sparkDays = $derived.by(() => {
		const set = entries;
		const out: { date: Date; on: boolean; first: boolean; label: string }[] = [];
		for (let i = 0; i < sparkDayCount; i++) {
			const cur = addDays(stripStart, i);
			const first = cur.getDate() === 1;
			out.push({
				date: cur,
				on: set.has(dayKey(cur)),
				first,
				label: first ? cur.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''
			});
		}
		return out;
	});

	const sparkMonths = $derived.by(() => {
		const LABEL_W = 38;
		const TODAY_LABEL_W = 36;
		const todayLeft = todayInWindow ? sparkContentW - SPARK_STEP - TODAY_LABEL_W : Infinity;
		const out: { leftPx: number; label: string }[] = [];
		let lastRight = -Infinity;
		sparkDays.forEach((d, i) => {
			if (!d.first) return;
			const left = i * SPARK_STEP;
			if (left < lastRight) return;
			if (left + LABEL_W > todayLeft) return;
			out.push({ leftPx: left, label: d.label });
			lastRight = left + LABEL_W;
		});
		return out;
	});

	// Drag scrolls the activity bar itself; the strip above stays the fine view.
	let sparkEl: HTMLElement | null = $state(null);
	let sparkW = $state(0);

	// Right-anchor the activity timeline across width changes, same as the date strip.
	let prevSparkW = 0;
	$effect(() => {
		const w = sparkW;
		const el = sparkEl;
		if (el && prevSparkW > 0 && w > 0 && w !== prevSparkW) {
			el.scrollLeft += prevSparkW - w;
		}
		prevSparkW = w;
	});
	let dragMoved = false;
	function dragScroll(el: HTMLElement, e: PointerEvent, onUp?: () => void) {
		if (e.button !== 0) return;
		dragMoved = false;
		const baseX = e.clientX;
		const baseScroll = el.scrollLeft;
		function move(ev: PointerEvent) {
			const dx = ev.clientX - baseX;
			if (Math.abs(dx) > 3) dragMoved = true;
			el.scrollLeft = baseScroll - dx;
		}
		function up() {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			onUp?.();
		}
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
	}

	// Start scrolled to today (right edge) when the bar appears.
	$effect(() => {
		if (!showActivity || !sparkEl) return;
		const el = sparkEl;
		requestAnimationFrame(() => {
			el.scrollLeft = el.scrollWidth;
		});
	});

	function sparkWheel(e: WheelEvent) {
		if (!sparkEl) return;
		e.preventDefault();
		sparkEl.scrollLeft += e.deltaY + e.deltaX;
	}

	$effect(() => {
		const d = selected;
		untrack(() => {
			if (!inWindow(d)) stripStart = windowStartFor(d, today);
			const el = sparkEl;
			if (!el) return;
			requestAnimationFrame(() => {
				const x = 3 + daysBetween(stripStart, d) * SPARK_STEP;
				if (x >= el.scrollLeft && x + SPARK_CELL <= el.scrollLeft + el.clientWidth) return;
				el.scrollLeft = x + SPARK_CELL / 2 - el.clientWidth / 2;
			});
		});
	});

	async function onDocPicked(id: string) {
		try {
			const [r] = await view.getMembers({ face, ids_in: [id] });
			const d = r ? rowDate(r) : null;
			if (d && !sameDay(d, selected)) selectDay(d);
		} catch (e) {
			console.error('journal pick failed', e);
		}
	}

	// a doc body creates the day's entry itself; it just borrows the journal's naming
	const docLabels = $derived({
		newTitle: `${isoDay(selected)} ${selected.toLocaleDateString(undefined, { weekday: 'long' })}`,
		empty: 'No entry for this day',
		create: 'Create entry',
		art: catAsleep
	});

	let bodyView: { reload(): unknown } | null = $state(null);
	export function reload() {
		void bodyView?.reload();
	}
</script>

<div class="journal" class:flow>
	{#if searching}
		<div class="hits">
			<ListFace {view} face={searchFace} onOpenRow={jumpToHit} editable={false} />
		</div>
	{:else}
		<div use:portal={dayBox}>
			<JournalDays {face} hasEntry={(d) => entries.has(dayKey(d))} solid={covered || lifted} />
		</div>
		{#if showActivity}
			<div class="day-nav">
				<div
					class="spark"
					bind:this={sparkEl}
					bind:clientWidth={sparkW}
					onpointerdown={(e) => sparkEl && dragScroll(sparkEl, e)}
					onwheel={sparkWheel}
					role="presentation"
				>
					<div class="spark-inner" style="width: {sparkContentW + 6}px">
						<div class="spark-row">
							{#each sparkDays as d (dayKey(d.date))}
								<button
									class="spark-cell"
									class:on={d.on}
									class:sel={sameDay(d.date, selected)}
									type="button"
									title={fullDate(d.date)}
									aria-label={fullDate(d.date)}
									onclick={() => {
										if (!dragMoved) selectDay(d.date);
									}}
								></button>
							{/each}
						</div>
						<div class="spark-months">
							{#each sparkMonths as m (m.leftPx)}
								<span class="spark-mlabel" style="left: {m.leftPx}px">{m.label}</span>
							{/each}
							{#if todayInWindow}
								<span class="spark-mlabel today" style="right: {SPARK_STEP}px">Today</span>
							{/if}
						</div>
					</div>
				</div>
			</div>
		{/if}

		<div class="entry">
			{#if bodyFace?.type === 'doc'}
				<div class="day-steps">
					{#each [-1, 1] as dir (dir)}
						{@const day = addDays(selected, dir)}
						{@const Icon = dir < 0 ? ChevronLeft : ChevronRight}
						<button
							class="day-step"
							type="button"
							aria-label={fullDate(day)}
							onclick={() => selectDay(day)}
						>
							<Icon size={18} strokeWidth={1.75} />
							<span class="step-label">{stepLabel(day)}</span>
						</button>
					{/each}
				</div>
			{/if}
			{#if bodyFace}
				<div class="body-face" class:doc={bodyFace.type === 'doc'}>
					{#key bodyFace.id}
						{#if bodyFace.type === 'doc'}
							<DocFace
								{view}
								face={bodyFace}
								{flow}
								scope={bodyScope}
								queryScope={face.additive_filter}
								labels={docLabels}
								picker={docPicker}
								{tab}
								{editor}
								{settings}
								{findBarAnchor}
								{dockTarget}
								onCreated={loadRows}
								onPicked={onDocPicked}
							/>
						{:else if bodyFace.type === 'list'}
							<ListFace
								bind:this={bodyView}
								{view}
								face={bodyFace}
								{onOpenRow}
								{createSignal}
								scope={bodyScope}
							/>
						{:else}
							<MasonryFace
								bind:this={bodyView}
								{view}
								face={bodyFace}
								{onOpenRow}
								{createSignal}
								scope={bodyScope}
							/>
						{/if}
					{/key}
				</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	.journal {
		padding: 0 24px;
	}

	.journal:not(.flow) {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}

	.day-nav {
		margin: 0 -3px;
	}

	.spark {
		padding: 2px 0 0;
		overflow-x: auto;
		scrollbar-width: none;
		touch-action: none;
		user-select: none;
	}

	.spark::-webkit-scrollbar {
		display: none;
	}

	.spark-inner {
		position: relative;
		box-sizing: border-box;
		padding: 0 3px;
	}

	.spark-row {
		display: flex;
		gap: 3px;
	}

	.spark-cell {
		width: 8px;
		height: 8px;
		flex: none;
		padding: 0;
		border: none;
		border-radius: 2px;
		background: var(--chip-bg);
		cursor: inherit;
	}

	.spark-cell.on {
		background: var(--color-accent);
	}

	.spark-cell:hover {
		box-shadow: 0 0 0 1px var(--color-ui-muted);
	}

	.spark-cell.sel {
		outline: 1px solid var(--color-text-primary);
		outline-offset: 1px;
		z-index: 1;
	}

	.spark-months {
		position: relative;
		height: 12px;
		margin-top: 4px;
	}

	.spark-mlabel {
		position: absolute;
		top: 0;
		font-size: 9px;
		line-height: 1;
		color: var(--color-ui-muted);
		white-space: nowrap;
		transform: translateX(-1px);
		pointer-events: none;
	}

	.spark-mlabel.today {
		transform: none;
		color: var(--color-text-secondary);
		font-weight: 500;
	}

	.entry {
		margin-top: 8px;
	}

	.journal:not(.flow) .entry {
		flex: 1;
		min-height: 0;
	}

	.entry {
		position: relative;
	}

	.journal.flow .entry:has(> .day-steps) {
		min-height: calc(100vh - 260px);
	}

	.day-steps {
		position: sticky;
		top: 50%;
		z-index: 2;
		display: flex;
		justify-content: space-between;
		height: 0;
		margin: 0 -24px;
		padding: 0 12px;
		pointer-events: none;
	}

	.day-step {
		position: relative;
		flex: none;
		display: flex;
		align-items: center;
		justify-content: center;
		width: clamp(0px, ((100% - var(--page-max-width, 1200px)) / 2 - 32px) * 999, 32px);
		height: 56px;
		padding: 0;
		border: none;
		border-radius: 8px;
		background: transparent;
		overflow: hidden;
		transform: translateY(-50%);
		color: var(--color-ui-dulled);
		cursor: pointer;
		pointer-events: auto;
		transition:
			color 90ms ease,
			background-color 90ms ease;
	}

	.day-step:hover {
		overflow: visible;
		background: var(--chip-bg);
		color: var(--color-text-primary);
	}

	.step-label {
		position: absolute;
		top: calc(100% + 4px);
		left: 50%;
		transform: translateX(-50%);
		font-family: var(--font-ui);
		font-size: 11px;
		white-space: nowrap;
		color: var(--color-ui-muted);
		opacity: 0;
		transition: opacity 90ms ease;
		pointer-events: none;
	}

	.day-step:hover .step-label {
		opacity: 1;
	}

	/* Body faces bring their own 24px gutter; cancel the journal's so it isn't doubled */
	.body-face {
		margin: 24px -24px 0;
	}

	/* the list brings its own 24px gutter */
	.hits {
		margin: 0 -24px;
	}

	.body-face.doc {
		margin-top: 0;
	}
</style>
