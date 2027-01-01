<script lang="ts">
	import { returnFocus } from '#lib/focus.js';
	import { besideMenu } from '#lib/util/flyout.js';
	import { untrack } from 'svelte';
	import { ChevronLeft, ChevronRight, Clock, Repeat, X } from '@lucide/svelte';
	import { repeatLabel } from '#lib/views/repeat.js';
	import { repeatPrompt } from '#lib/views/repeatMenu.svelte.js';
	import RepeatEditor from './RepeatEditor.svelte';
	import { isRelativeDate, resolveRelativeDate } from '#lib/views/dateFormat.js';

	let {
		open = $bindable(false),
		anchor,
		value,
		mode = 'date',
		allowTime = true,
		clearable = true,
		relative = false,
		title,
		repeat,
		onRepeat,
		onChange
	}: {
		open: boolean;
		anchor: HTMLElement | null;
		value: unknown;
		mode?: 'date' | 'datetime';
		allowTime?: boolean;
		clearable?: boolean;
		title?: string;
		repeat?: unknown;
		onRepeat?: (value: string | null) => void;
		relative?: boolean; // keep "today", "tomorrow" etc. as tokens instead of resolving them
		onChange: (value: string | null) => void;
	} = $props();

	let repeatOpen = $state(false);
	let repeatEl: HTMLButtonElement | null = $state(null);
	let popEl: HTMLDivElement | null = $state(null);
	let textEl: HTMLInputElement | null = $state(null);
	let timeEl: HTMLInputElement | null = $state(null);
	let timeText = $state('');
	let timeFocused = $state(false);
	const timeInvalid = $derived(
		timeFocused && timeText.trim() !== '' && parseTime(timeText) === null
	);
	let pos: { top: number; left: number } = $state({ top: 0, left: 0 });
	let textValue = $state('');
	let textFocused = $state(false);
	let relToken: string | null = $state(null);

	// Non-empty text that doesn't parse, flag the input as invalid (red)
	const textInvalid = $derived(
		textValue.trim() !== '' && parseFlexible(textValue) === null && !isRelativeDate(textValue)
	);

	const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
	const MONTHS = [
		'January',
		'February',
		'March',
		'April',
		'May',
		'June',
		'July',
		'August',
		'September',
		'October',
		'November',
		'December'
	];

	// Working selection
	let selY: number | null = $state(null);
	let selM: number | null = $state(null);
	let selD: number | null = $state(null);
	let hasTime = $state(false);
	// hh is canonical 24-hour (0-23)
	let hh = $state(0);
	let mm = $state('00');

	const tzLabel = (() => {
		try {
			return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time';
		} catch {
			return 'local time';
		}
	})();

	function parseTime(raw: string): { hh: number; mm: number } | null {
		const t = raw.toLowerCase().replace(/[\s.]+/g, '');
		if (!t) return null;
		const m = t.match(/^(\d{1,2})(?::?(\d{2}))?(a|p|am|pm)?$/);
		if (!m) return null;
		let h = parseInt(m[1], 10);
		const min = m[2] ? parseInt(m[2], 10) : 0;
		if (min > 59) return null;
		if (m[3]) {
			if (h < 1 || h > 12) return null;
			h = (h % 12) + (m[3].startsWith('p') ? 12 : 0);
		} else if (h > 23) return null;
		return { hh: h, mm: min };
	}

	function timeString(): string {
		return new Date(2000, 0, 1, hh, parseInt(mm, 10) || 0).toLocaleTimeString(undefined, {
			hour: 'numeric',
			minute: '2-digit',
			hour12: !prefers24h()
		});
	}

	function commitTime() {
		const t = parseTime(timeText);
		if (t) {
			hh = t.hh;
			mm = pad(t.mm);
			commit();
		}
		timeText = timeString();
	}

	function stepTime(delta: number) {
		const total = hh * 60 + (parseInt(mm, 10) || 0);
		const step = Math.abs(delta);
		const snapped =
			delta > 0 ? Math.floor(total / step) * step + step : Math.ceil(total / step) * step - step;
		const next = ((snapped % 1440) + 1440) % 1440;
		hh = Math.floor(next / 60);
		mm = pad(next % 60);
		timeText = timeString();
		commit();
	}

	function addTime() {
		const n = new Date();
		if (!hasSelection) {
			selY = n.getFullYear();
			selM = n.getMonth();
			selD = n.getDate();
			viewYear = selY;
			viewMonth = selM;
		}
		const next = (Math.ceil((n.getHours() * 60 + n.getMinutes()) / 30) * 30) % 1440;
		hh = Math.floor(next / 60);
		mm = pad(next % 60);
		hasTime = true;
		timeText = timeString();
		commit();
		requestAnimationFrame(() => {
			timeEl?.focus();
			timeEl?.select();
		});
	}

	function removeTime() {
		hasTime = false;
		commit();
	}

	let viewYear = $state(new Date().getFullYear());
	let viewMonth = $state(new Date().getMonth());

	const today = new Date();
	const todayKey = key(today.getFullYear(), today.getMonth(), today.getDate());

	function pad(n: number): string {
		return String(n).padStart(2, '0');
	}

	function key(y: number, m: number, d: number): string {
		return `${y}-${pad(m + 1)}-${pad(d)}`;
	}

	function parse(
		v: unknown
	): { y: number; m: number; d: number; hh: string; mm: string; time: boolean } | null {
		if (typeof v !== 'string') return null;
		const m = v.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
		if (!m) return null;
		return {
			y: +m[1],
			m: +m[2] - 1,
			d: +m[3],
			hh: m[4] ?? '00',
			mm: m[5] ?? '00',
			time: m[4] !== undefined
		};
	}

	// ── Flexible text parsing (Notion-style) ────────────────────────────────────
	// Accepts: "jul 15", "15 jul", "jan 20 2025", "2025-01-20", "1/20/2025",
	//          "20/1/25", "today", "tomorrow", "yesterday", optional trailing time
	//          like "jul 15 3pm" / "jul 15 15:30".
	const MONTH_LOOKUP: Record<string, number> = {
		jan: 0,
		feb: 1,
		mar: 2,
		apr: 3,
		may: 4,
		jun: 5,
		jul: 6,
		aug: 7,
		sep: 8,
		oct: 9,
		nov: 10,
		dec: 11
	};

	function parseFlexible(
		raw: string
	): { y: number; m: number; d: number; hh: number | null; mm: number } | null {
		let s = raw.trim().toLowerCase();
		if (!s) return null;
		const n = new Date();

		// Pull an optional trailing time first ("3pm", "3:30 pm", "15:30")
		let th: number | null = null;
		let tm = 0;
		const timeMatch = s.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|\b(\d{1,2}):(\d{2})\b/);
		if (timeMatch) {
			if (timeMatch[3]) {
				th = (parseInt(timeMatch[1], 10) % 12) + (timeMatch[3] === 'pm' ? 12 : 0);
				tm = timeMatch[2] ? parseInt(timeMatch[2], 10) : 0;
			} else {
				th = parseInt(timeMatch[4], 10);
				tm = parseInt(timeMatch[5], 10);
			}
			s = (s.slice(0, timeMatch.index) + s.slice(timeMatch.index! + timeMatch[0].length)).trim();
		}

		const withTime = (y: number, m: number, d: number) =>
			y < 1 || y > 9999
				? null
				: {
						y,
						m,
						d,
						hh: th !== null ? Math.max(0, Math.min(23, th)) : null,
						mm: Math.max(0, Math.min(59, tm))
					};

		// Relative keywords
		if (s === '' && th !== null) return withTime(n.getFullYear(), n.getMonth(), n.getDate());
		if (s === 'today' || s === 'now') return withTime(n.getFullYear(), n.getMonth(), n.getDate());
		if (s === 'tomorrow') {
			const d = new Date(n);
			d.setDate(d.getDate() + 1);
			return withTime(d.getFullYear(), d.getMonth(), d.getDate());
		}
		if (s === 'yesterday') {
			const d = new Date(n);
			d.setDate(d.getDate() - 1);
			return withTime(d.getFullYear(), d.getMonth(), d.getDate());
		}

		// ISO: 2025-01-20
		let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
		if (m) return withTime(+m[1], +m[2] - 1, +m[3]);

		// Numeric slashes: m/d, m/d/yy, m/d/yyyy  (US-style month-first)
		m = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
		if (m) {
			let y = m[3] ? +m[3] : n.getFullYear();
			if (y < 100) y += 2000;
			return withTime(y, Math.min(11, +m[1] - 1), +m[2]);
		}

		// Month name forms: "jul 15", "jul 15 2025", "15 jul", "15 jul 2025"
		const mon = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/);
		if (mon) {
			const monthIdx = MONTH_LOOKUP[mon[1]];
			const nums = s.replace(mon[0], ' ').match(/\d{1,4}/g) ?? [];
			let day: number | null = null;
			let year = n.getFullYear();
			for (const tok of nums) {
				const v = parseInt(tok, 10);
				if (tok.length === 4 || v > 31) year = v;
				else if (day === null) day = v;
			}
			if (day !== null && day >= 1 && day <= 31) return withTime(year, monthIdx, day);
		}

		return null;
	}

	// Readable form of the current selection, e.g. "Jul 15, 2025" or "Jul 15, 2025 3:30pm"
	function selectionText(): string {
		if (selY === null || selM === null || selD === null) return '';
		const dt = new Date(selY, selM, selD, hh, parseInt(mm, 10) || 0);
		return dt.toLocaleDateString(undefined, {
			month: 'short',
			day: 'numeric',
			year: 'numeric'
		});
	}

	function commitText(close = true) {
		if (relative && isRelativeDate(textValue)) {
			onChange(textValue.trim().toLowerCase());
			if (close) open = false;
			return;
		}
		relToken = null;
		const p = parseFlexible(textValue);
		if (!p) {
			textValue = selectionText();
			return;
		} // revert invalid input
		selY = p.y;
		selM = p.m;
		selD = p.d;
		viewYear = p.y;
		viewMonth = p.m;
		if (p.hh !== null) {
			hasTime = true;
			hh = p.hh;
			mm = pad(p.mm);
		}
		commit();
		if (close && !showTime) open = false;
	}

	const cells = $derived.by(() => {
		const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
		const out: { y: number; m: number; d: number; outside: boolean }[] = [];
		for (let i = 0; i < 42; i++) {
			const dt = new Date(viewYear, viewMonth, i - firstWeekday + 1);
			out.push({
				y: dt.getFullYear(),
				m: dt.getMonth(),
				d: dt.getDate(),
				outside: dt.getMonth() !== viewMonth
			});
		}
		return out;
	});

	const showTime = $derived(mode === 'datetime' || hasTime);
	const hasSelection = $derived(selY !== null && selM !== null && selD !== null);

	function prevMonth() {
		if (viewMonth === 0) {
			viewMonth = 11;
			viewYear--;
		} else viewMonth--;
	}

	function nextMonth() {
		if (viewMonth === 11) {
			viewMonth = 0;
			viewYear++;
		} else viewMonth++;
	}

	let cursor: { y: number; m: number; d: number } | null = $state(null);

	function defaultCursor(): { y: number; m: number; d: number } {
		if (hasSelection) return { y: selY!, m: selM!, d: selD! };
		const n = new Date(viewYear, viewMonth, 1);
		return { y: n.getFullYear(), m: n.getMonth(), d: 1 };
	}

	function moveCursor(days: number, months: number) {
		const c = cursor ?? defaultCursor();
		const clampD = months !== 0 ? Math.min(c.d, new Date(c.y, c.m + months + 1, 0).getDate()) : c.d;
		const dt = new Date(c.y, c.m + months, clampD + days);
		cursor = { y: dt.getFullYear(), m: dt.getMonth(), d: dt.getDate() };
		viewYear = cursor.y;
		viewMonth = cursor.m;
	}

	function compose(): string | null {
		if (selY === null || selM === null || selD === null) return null;
		const date = key(selY, selM, selD);
		return showTime ? `${date}T${pad(hh)}:${clampMM(mm)}` : date;
	}

	let lastSent: string | null = null;

	function commit() {
		const v = compose();
		if (v === null || v === lastSent) return;
		lastSent = v;
		onChange(v);
	}

	function pickDay(c: { y: number; m: number; d: number }) {
		relToken = null;
		selY = c.y;
		selM = c.m;
		selD = c.d;
		commit();
		if (!showTime) open = false;
	}

	function setNow() {
		const n = new Date();
		selY = n.getFullYear();
		selM = n.getMonth();
		selD = n.getDate();
		viewYear = n.getFullYear();
		viewMonth = n.getMonth();
		if (showTime) {
			hh = n.getHours();
			mm = pad(n.getMinutes());
		}
		commit();
		if (!showTime) open = false;
	}

	function clear() {
		onChange(null);
		open = false;
	}

	function clampMM(v: string): string {
		const n = Math.max(0, Math.min(59, parseInt(v || '0', 10) || 0));
		return pad(n);
	}

	function prefers24h(): boolean {
		try {
			return !Intl.DateTimeFormat([], { hour: 'numeric' }).resolvedOptions().hour12;
		} catch {
			return false;
		}
	}

	let wasOpen = false;

	$effect(() => {
		if (repeatPrompt.current) open = false;
	});

	$effect(() => {
		if (open && !wasOpen) {
			wasOpen = true;
			untrack(() => {
				relToken = relative && isRelativeDate(value) ? value : null;
				const p = parse(resolveRelativeDate(value) ?? value);
				if (p) {
					selY = p.y;
					selM = p.m;
					selD = p.d;
					viewYear = p.y;
					viewMonth = p.m;
					hasTime = p.time;
					hh = parseInt(p.hh, 10) || 0;
					mm = p.mm;
				} else {
					selY = selM = selD = null;
					viewYear = today.getFullYear();
					viewMonth = today.getMonth();
					hasTime = false;
					hh = 0;
					mm = '00';
				}
				textValue = relToken ?? selectionText();
				timeText = timeString();
				lastSent = relToken ? null : compose();
				cursor = null;
			});
			requestAnimationFrame(() => {
				position();
				textEl?.focus();
				textEl?.select();
			});
			const reposition = () => position();
			window.addEventListener('resize', reposition);
			window.addEventListener('scroll', reposition, true);
			document.addEventListener('pointerdown', onDocPointerDown);
			document.addEventListener('keydown', onKey);
			return () => {
				window.removeEventListener('resize', reposition);
				window.removeEventListener('scroll', reposition, true);
				document.removeEventListener('pointerdown', onDocPointerDown);
				document.removeEventListener('keydown', onKey);
			};
		}
		if (!open) {
			wasOpen = false;
			repeatOpen = false;
		}
	});

	// Keep the text field mirroring the calendar selection, except while the user
	// is actively typing in it (so we don't clobber their input mid-keystroke).
	$effect(() => {
		selY;
		selM;
		selD;
		hh;
		mm;
		showTime;
		if (open && !textFocused) untrack(() => (textValue = relToken ?? selectionText()));
		if (open && !timeFocused) untrack(() => (timeText = timeString()));
	});

	// Reposition when the popup's height changes (time row / footer toggling)
	$effect(() => {
		showTime;
		hasSelection;
		if (open) requestAnimationFrame(() => position(true));
	});

	function position(keepLeft = false) {
		if (!anchor?.isConnected || !popEl) return;
		const a = anchor.getBoundingClientRect();
		const m = popEl.getBoundingClientRect();
		const fly = besideMenu(anchor, m);
		if (fly) {
			pos = fly;
			return;
		}
		const margin = 4;
		const pad = 8;
		// Prefer below the anchor; flip above if it would overflow the bottom
		let top = a.bottom + margin;
		if (top + m.height > window.innerHeight - pad) {
			top = a.top - margin - m.height;
		}
		let left = keepLeft ? pos.left : a.left;
		if (!keepLeft && left + m.width > window.innerWidth - pad) {
			left = a.right - m.width;
		}
		// Final hard clamp so it can never leave the viewport
		top = Math.max(pad, Math.min(top, window.innerHeight - pad - m.height));
		left = Math.max(pad, Math.min(left, window.innerWidth - pad - m.width));
		pos = { top, left };
	}

	function onDocPointerDown(e: PointerEvent) {
		if (!open) return;
		if (popEl?.contains(e.target as Node)) return;
		if (anchor?.contains(e.target as Node)) return;
		open = false;
	}

	function onKey(e: KeyboardEvent) {
		if (!open || repeatOpen) return;
		if (e.key === 'Escape') {
			open = false;
			e.preventDefault();
			return;
		}
		// While typing in the text field, leave arrow keys to the caret
		if (textFocused || timeFocused) return;
		if (e.key === 'ArrowLeft') {
			moveCursor(0, -1);
			e.preventDefault();
		} else if (e.key === 'ArrowRight') {
			moveCursor(0, 1);
			e.preventDefault();
		} else if (e.key === 'ArrowUp') {
			moveCursor(-7, 0);
			e.preventDefault();
		} else if (e.key === 'ArrowDown') {
			moveCursor(7, 0);
			e.preventDefault();
		} else if (e.key === 'Enter' && cursor) {
			pickDay(cursor);
			e.preventDefault();
		}
	}
</script>

{#if open}
	<div
		class="pop"
		use:returnFocus
		bind:this={popEl}
		style:top="{pos.top}px"
		style:left="{pos.left}px"
		role="dialog"
	>
		{#if title}<div class="pop-title">{title}</div>{/if}
		<input
			class="date-text"
			class:invalid={textInvalid}
			bind:this={textEl}
			bind:value={textValue}
			placeholder="Jul 15, 2025"
			spellcheck="false"
			autocomplete="off"
			onfocus={() => (textFocused = true)}
			onblur={(e) => {
				textFocused = false;
				if (popEl?.contains(e.relatedTarget as Node)) return;
				commitText(false);
			}}
			onkeydown={(e) => {
				if (e.key === 'Enter') {
					e.preventDefault();
					commitText();
				} else if (e.key === 'Escape') {
					e.preventDefault();
					open = false;
					return;
				}
				e.stopPropagation();
			}}
		/>

		<div class="head">
			<span class="title">{MONTHS[viewMonth]} {viewYear}</span>
			<button type="button" class="today-btn" onclick={setNow}>
				{mode === 'datetime' ? 'Now' : 'Today'}
			</button>
			<button type="button" class="nav" aria-label="Previous month" onclick={prevMonth}>
				<ChevronLeft size={15} strokeWidth={2} />
			</button>
			<button type="button" class="nav" aria-label="Next month" onclick={nextMonth}>
				<ChevronRight size={15} strokeWidth={2} />
			</button>
		</div>

		<div class="grid weekdays">
			{#each WEEKDAYS as w (w)}<span class="weekday">{w}</span>{/each}
		</div>

		<div class="grid days">
			{#each cells as c (c.y + '-' + c.m + '-' + c.d)}
				{@const k = key(c.y, c.m, c.d)}
				{@const isSel = hasSelection && selY === c.y && selM === c.m && selD === c.d}
				{@const isCur = !!cursor && cursor.y === c.y && cursor.m === c.m && cursor.d === c.d}
				<button
					type="button"
					class="day"
					class:outside={c.outside}
					class:today={k === todayKey}
					class:selected={isSel}
					class:cursor={isCur}
					onclick={() => pickDay(c)}
				>
					{c.d}
				</button>
			{/each}
		</div>

		{#if (allowTime && mode === 'date') || showTime || (hasSelection && clearable) || onRepeat}
			<div class="opts">
				{#if showTime}
					<div class="time-row" class:invalid={timeInvalid} title="Times shown in {tzLabel}">
						<Clock size={13} strokeWidth={1.75} />
						<input
							class="time-input"
							bind:this={timeEl}
							bind:value={timeText}
							spellcheck="false"
							autocomplete="off"
							onfocus={() => (timeFocused = true)}
							onblur={() => {
								timeFocused = false;
								commitTime();
							}}
							onkeydown={(e) => {
								if (e.key === 'ArrowUp') {
									e.preventDefault();
									stepTime(e.shiftKey ? 60 : 15);
								} else if (e.key === 'ArrowDown') {
									e.preventDefault();
									stepTime(e.shiftKey ? -60 : -15);
								} else if (e.key === 'Enter') {
									e.preventDefault();
									commitTime();
									open = false;
								} else if (e.key === 'Escape') {
									e.preventDefault();
									open = false;
									return;
								}
								e.stopPropagation();
							}}
						/>
						{#if mode === 'date'}
							<button type="button" class="time-x" aria-label="Remove time" onclick={removeTime}>
								<X size={12} strokeWidth={2} />
							</button>
						{/if}
					</div>
				{:else if allowTime && mode === 'date'}
					<button type="button" class="opt-btn" onclick={addTime}>
						<Clock size={13} strokeWidth={1.75} />
						<span>Add time</span>
					</button>
				{/if}
				{#if onRepeat}
					<button
						type="button"
						class="opt-btn"
						bind:this={repeatEl}
						onclick={() => (repeatOpen = !repeatOpen)}
					>
						<Repeat size={13} strokeWidth={1.75} />
						<span>{repeatLabel(repeat) || 'Repeat'}</span>
					</button>
				{/if}
				{#if hasSelection && clearable}
					<button type="button" class="opt-btn" onclick={clear}>
						<X size={13} strokeWidth={2} />
						<span>Clear</span>
					</button>
				{/if}
			</div>
		{/if}
		{#if onRepeat}
			<RepeatEditor
				bind:open={repeatOpen}
				anchor={repeatEl}
				placement="right"
				value={repeat}
				day={compose() ?? undefined}
				onChange={(v) => {
					open = false;
					onRepeat(v);
				}}
			/>
		{/if}
	</div>
{/if}

<style>
	.pop {
		--cell: 32px;
		position: fixed;
		z-index: 1000;
		box-sizing: border-box;
		width: calc(var(--cell) * 7 + 18px);
		max-height: calc(100vh - 16px);
		overflow-y: auto;
		background: var(--color-bg);
		border: 1px solid var(--color-border);
		border-radius: 10px;
		box-shadow: var(--menu-shadow);
		padding: 8px;
		font-family: var(--font-ui);
		color: var(--color-text-primary);
		user-select: none;
	}

	.pop-title {
		padding: 0 4px 6px;
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--color-ui-dulled);
	}

	.date-text {
		box-sizing: border-box;
		width: 100%;
		height: 28px;
		margin-bottom: 8px;
		padding: 0 9px;
		border: none;
		border-radius: 6px;
		background: var(--chip-bg);
		font: inherit;
		font-size: 13px;
		color: var(--color-text-primary);
		outline: none;
		transition: background-color 120ms ease;
	}

	.date-text:hover,
	.date-text:focus {
		background: var(--chip-bg-hover);
	}

	.date-text.invalid {
		color: var(--error-fg);
		text-decoration: underline;
		text-decoration-color: var(--error-fg);
		text-underline-offset: 3px;
	}

	.date-text::placeholder {
		color: var(--color-ui-dulled);
	}

	.head {
		display: flex;
		align-items: center;
		gap: 2px;
		padding: 0 0 4px 6px;
	}

	.title {
		flex: 1;
		font-size: 13px;
		font-weight: 600;
	}

	.today-btn {
		height: 24px;
		padding: 0 6px;
		border: 0;
		border-radius: 5px;
		background: transparent;
		font: inherit;
		font-size: 12px;
		color: var(--color-ui-muted);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.nav {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border: 0;
		border-radius: 5px;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.today-btn:hover,
	.nav:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.grid {
		display: grid;
		grid-template-columns: repeat(7, var(--cell));
	}

	.weekday {
		display: flex;
		align-items: center;
		justify-content: center;
		height: 24px;
		font-size: 10px;
		font-weight: 500;
		color: var(--color-ui-dulled);
	}

	.day {
		display: flex;
		align-items: center;
		justify-content: center;
		width: calc(var(--cell) - 2px);
		height: calc(var(--cell) - 2px);
		margin: 1px;
		padding: 0;
		border: 0;
		border-radius: 7px;
		background: transparent;
		font: inherit;
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		color: var(--color-text-primary);
		cursor: pointer;
		transition:
			background-color 100ms ease,
			color 100ms ease;
	}

	.day:hover {
		background: var(--chip-bg-hover);
	}

	.day.outside {
		color: var(--color-ui-dulled);
	}

	.day.today {
		background: var(--accent-a14);
		color: var(--color-accent);
		font-weight: 600;
	}

	.day.today:hover {
		background: var(--accent-a14);
	}

	.day.selected,
	.day.selected:hover {
		background: var(--color-accent);
		color: var(--color-accent-contrast);
	}

	.day.cursor:not(.selected) {
		background: var(--chip-bg-hover);
	}

	.opts {
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin-top: 6px;
		padding-top: 6px;
		border-top: 1px solid var(--menu-search-divider);
	}

	.opt-btn {
		display: flex;
		align-items: center;
		gap: 7px;
		width: 100%;
		height: 30px;
		padding: 0 6px;
		border: 0;
		border-radius: 6px;
		background: transparent;
		font: inherit;
		font-size: 12.5px;
		color: var(--color-ui-muted);
		text-align: left;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.opt-btn:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.opt-btn :global(svg) {
		flex-shrink: 0;
	}

	.time-row {
		display: flex;
		align-items: center;
		gap: 7px;
		height: 30px;
		padding: 0 6px;
		border-radius: 6px;
		color: var(--color-ui-muted);
		transition: background-color 120ms ease;
	}

	.time-row:hover,
	.time-row:focus-within {
		background: var(--chip-bg-hover);
	}

	.time-row > :global(svg) {
		flex-shrink: 0;
	}

	.time-input {
		flex: 1;
		min-width: 0;
		padding: 0;
		border: none;
		background: transparent;
		font: inherit;
		font-size: 13px;
		font-variant-numeric: tabular-nums;
		color: var(--color-text-primary);
		outline: none;
	}

	.time-row.invalid .time-input {
		color: var(--error-fg);
		text-decoration: underline;
		text-decoration-color: var(--error-fg);
		text-underline-offset: 3px;
	}

	.time-x {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 18px;
		height: 18px;
		padding: 0;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.time-x:hover {
		background: var(--chip-divider);
		color: var(--color-text-primary);
	}
</style>
