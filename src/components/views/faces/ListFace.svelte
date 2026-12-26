<script lang="ts" module>
	import { PreviewCache, type Preview } from '#lib/views/FaceRows.svelte.js';

	type Kept = Pick<FaceRows, 'rows' | 'rowTags' | 'total' | 'sources' | 'folders'> & {
		shown: number;
		previews: Record<string, Preview>;
	};
	const kept = new Map<string, Kept>();
	const KEPT_MAX = 20;
	const STEP = 100;
	const previewCache = new PreviewCache();
</script>

<script lang="ts">
	import { SvelteSet } from 'svelte/reactivity';
	import type View from '#lib/models/View.svelte.js';
	import type {
		FilterNode,
		MemberRow,
		StatusOption,
		ViewFace,
		ViewField
	} from '#lib/models/View.svelte.js';
	import { onSourceReconciled } from '#lib/models/Source.js';
	import { FaceRows, PastedImages, RowPlaces, cardDate } from '#lib/views/FaceRows.svelte.js';
	import { rawStatefulValue, valueFor, fieldLabel } from '#lib/views/fieldValue.js';
	import {
		dateGroupSort,
		isStatusField,
		isManualSort,
		saveStatuses
	} from '#lib/models/View.svelte.js';
	import { dayHeading } from '#lib/views/dateFormat.js';
	import { isoDay } from '#lib/views/journalDays.svelte.js';
	import { dueState } from '#lib/views/fieldValue.js';
	import { readPerson } from '#lib/views/people.js';
	import { checkDone, statusOf, statusKind, statusColor } from '#lib/views/fieldValue.js';
	import StatusIcon from '../StatusIcon.svelte';
	import PdfIcon from '../../ui/PdfIcon.svelte';
	import { leave } from '#lib/views/FaceRows.svelte.js';
	import { history } from '#lib/views/FaceRows.svelte.js';
	import { highlightTitle } from '#lib/util/dom.js';
	import RowChips from '../RowChips.svelte';
	import Subtasks from '../Subtasks.svelte';
	import SectionHead from '../SectionHead.svelte';
	import RowEditors from '../editors/RowEditors.svelte';
	import NoteCard from '../NoteCard.svelte';
	import { scrollerOf as scrollBoxOf } from '../FeedCard.svelte';
	import Pill from '../Pill.svelte';
	import {
		Check,
		PanelRight,
		Plus,
		ChevronDown,
		CornerDownLeft,
		GripVertical
	} from '@lucide/svelte';
	import { openHow } from '#lib/views/FaceRows.svelte.js';
	import { onMount, tick, untrack } from 'svelte';
	import SharedMark from '../../ui/SharedMark.svelte';
	import TodayMark from '../../ui/TodayMark.svelte';
	import { startMove, endMove } from '#lib/views/move.svelte.js';
	import { nameGuard } from '#lib/util/paths.js';
	import { selectionIn, restoreSelection } from '#lib/util/dom.js';

	let {
		view,
		face,
		onOpenRow,
		onNew,
		scope = null,
		onTotal,
		autoFocus = true,
		moveable = false,
		editable = true,
		reorderable = true,
		limit
	}: {
		view: View;
		face: ViewFace;
		onOpenRow?: (rowId: string, newTab?: boolean | 'side') => void;
		onNew?: (field?: ViewField, value?: unknown) => void;
		scope?: FilterNode | null;
		onTotal?: (n: number) => void; // how many rows the current search and scope leave
		autoFocus?: boolean; // the first row takes focus once loaded, if nothing else has it
		moveable?: boolean; // rows drag out as documents to drop on a folder (no in-list reorder then)
		editable?: boolean;
		reorderable?: boolean;
		limit?: number;
	} = $props();

	let shown = $state(STEP);
	const rows: FaceRows = new FaceRows(
		() => view,
		() => face,
		() => scope,
		() => limit ?? shown
	);
	let previews: Record<string, Preview> = $state({});
	const returning = untrack(() => kept.get(rows.signature()));
	if (returning) {
		shown = returning.shown;
		previews = returning.previews;
		rows.rows = returning.rows.slice(0, untrack(() => limit) ?? returning.shown);
		rows.rowTags = returning.rowTags;
		rows.total = returning.total;
		rows.sources = returning.sources;
		rows.folders = returning.folders;
		rows.loading = false;
	}
	let loadedKey: string | null = $state(null);
	$effect(() => {
		if (rows.loading) return;
		void rows.rows;
		loadedKey = untrack(() => (rows.query ? null : rows.signature()));
	});
	$effect(() => {
		if (!loadedKey) return;
		const { rowTags, total, sources, folders } = rows;
		kept.set(loadedKey, { rows: rows.rows, rowTags, total, sources, folders, shown, previews });
		if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value!);
	});
	let editors: RowEditors = $state()!;

	$effect(() => {
		if (!rows.loading) onTotal?.(rows.total);
	});

	// ── Group by: a presentation split over the loaded rows, headed like dashboard sections ──
	const groupField = $derived.by(() => {
		const id = (face.config.group_by ?? null) as string | null;
		return id ? (view.fields.find((f) => f.id === id) ?? null) : null;
	});
	const TODO_DONE = 'tag:todo/done';
	const unfolded = new SvelteSet<string>();

	function toggleSubtasks(id: string) {
		if (!unfolded.delete(id)) unfolded.add(id);
	}

	const dateSort = $derived(dateGroupSort(face, view.fields));
	const dated = $derived(!!dateSort && face.config.layout !== 'grid');

	function dayOf(row: MemberRow): string {
		const f = groupField!;
		if (f.type === 'created_at') return isoDay(new Date(row.created_at));
		if (f.type === 'updated_at') return isoDay(new Date(row.updated_at));
		return String(rawStatefulValue(row, f) ?? '').match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? '';
	}

	function besideDay(fields: ViewField[], row: MemberRow): ViewField[] {
		if (!dated) return fields;
		const timed = /[T ]\d{2}:/.test(String(rawStatefulValue(row, groupField!) ?? ''));
		return dayOf(row) && !timed ? fields.filter((f) => f.id !== groupField!.id) : fields;
	}

	function dayState(items: MemberRow[]) {
		return items.map((r) => dueState(r, groupField!)).find(Boolean) ?? null;
	}
	const collapsedGroups = $derived(new Set((face.config.collapsed_groups ?? []) as string[]));

	function boolGroup(f: ViewField, on: boolean): { key: string; label: string } {
		if (f.id === TODO_DONE) return on ? { key: '1', label: 'Done' } : { key: '0', label: 'Todo' };
		return on
			? { key: '1', label: fieldLabel(f) }
			: { key: '0', label: `Not ${fieldLabel(f).toLowerCase()}` };
	}

	function groupOf(row: MemberRow): { key: string; label: string } {
		const f = groupField!;
		if (f.type === 'boolean') return boolGroup(f, rawStatefulValue(row, f) === true);
		if (dateSort) {
			const day = dayOf(row);
			return { key: day, label: day ? dayHeading(day).label : 'No date' };
		}
		if (f.type === 'person') {
			const who = readPerson(rawStatefulValue(row, f));
			return who ? { key: who.key, label: who.name } : { key: '', label: 'No one' };
		}
		const v = isStatusField(f) ? statusOf(row, f) : valueFor(f, row);
		return v ? { key: v, label: v } : { key: '', label: `No ${fieldLabel(f).toLowerCase()}` };
	}

	const groups = $derived.by(() => {
		const f = groupField;
		if (!f) return [{ key: '', label: '', items: rows.rows }];
		const map = new Map<string, { key: string; label: string; items: MemberRow[] }>();
		if (f.type === 'boolean') map.set('0', { ...boolGroup(f, false), items: [] });
		for (const row of rows.rows) {
			const g = groupOf(row);
			(map.get(g.key) ?? map.set(g.key, { ...g, items: [] }).get(g.key)!).items.push(row);
		}
		if (dateSort) {
			const way = dateSort.direction === 'desc' ? -1 : 1;
			return [...map.values()].sort(
				(a, b) => Number(a.key === '') - Number(b.key === '') || way * a.key.localeCompare(b.key)
			);
		}
		const options = ((f.config?.options ?? []) as { value: string }[]).map((o) => o.value);
		const rank = (key: string) => {
			const i = options.indexOf(key);
			return i < 0 ? options.length : i;
		};
		const out = [...map.values()].sort(
			(a, b) =>
				Number(a.key === '') - Number(b.key === '') ||
				rank(a.key) - rank(b.key) ||
				a.label.localeCompare(b.label)
		);
		const live = groupOrder;
		return live ? out.sort((a, b) => live.indexOf(a.key) - live.indexOf(b.key)) : out;
	});

	let groupOrder: string[] | null = $state(null);
	let groupDragKey: string | null = $state(null);
	let groupArm: { key: string; y: number; grab: number; height: number } | null = null;

	function armGroupDrag(e: PointerEvent, key: string) {
		if (e.button !== 0 || groupField?.type !== 'select') return;
		e.preventDefault();
		const el = (e.currentTarget as HTMLElement).closest<HTMLElement>('.group');
		const r = el?.getBoundingClientRect();
		groupArm = { key, y: e.clientY, grab: r ? e.clientY - r.top : 0, height: r?.height ?? 0 };
		window.addEventListener('pointermove', onGroupMove);
		window.addEventListener('pointerup', onGroupUp);
	}

	function onGroupMove(e: PointerEvent) {
		const a = groupArm;
		if (!a) return;
		if (!groupDragKey) {
			if (Math.abs(e.clientY - a.y) < DRAG_PX) return;
			groupDragKey = a.key;
			groupOrder = groups.map((g) => g.key);
		}
		const els = Array.from(listEl?.querySelectorAll<HTMLElement>('.group[data-group]') ?? []);
		const cur = els.findIndex((el) => el.dataset.group === groupDragKey);
		if (cur < 0 || !groupOrder) return;
		const top = e.clientY - a.grab;
		const bottom = top + a.height;
		let next = cur;
		for (let i = cur + 1; i < els.length; i++) {
			const r = els[i].getBoundingClientRect();
			if (bottom > r.top + r.height / 2) next = i;
			else break;
		}
		for (let i = cur - 1; i >= 0; i--) {
			const r = els[i].getBoundingClientRect();
			if (top < r.top + r.height / 2) next = i;
			else break;
		}
		if (next === cur) return;
		const order = [...groupOrder];
		const [moved] = order.splice(cur, 1);
		order.splice(next, 0, moved);
		groupOrder = order;
	}

	function onGroupUp() {
		window.removeEventListener('pointermove', onGroupMove);
		window.removeEventListener('pointerup', onGroupUp);
		groupArm = null;
		const f = groupField;
		const order = groupOrder;
		groupDragKey = null;
		if (!order || !f) return;
		swallowClick = true;
		const options = (f.config?.options ?? []) as { value: string; [k: string]: unknown }[];
		const present = new Set(order.filter((k) => options.some((o) => o.value === k)));
		const queue = order.filter((k) => present.has(k));
		const byValue = new Map(options.map((o) => [o.value, o]));
		const next = options.map((o) => (present.has(o.value) ? byValue.get(queue.shift()!)! : o));
		if (next.some((o, i) => o !== options[i])) {
			if (isStatusField(f))
				saveStatuses(next.map((o) => ({ ...o, done: !!o.done }) as StatusOption));
			else f.config.options = next;
		}
		groupOrder = null;
	}

	const crossGroup = $derived(groupField?.type === 'boolean' || groupField?.type === 'select');

	function writeGroup(row: MemberRow, key: string) {
		const f = groupField!;
		rows.writeCell(row, f, f.type === 'boolean' ? key === '1' : key || null);
	}

	const newGroup = $derived(groupField?.type === 'boolean' ? '0' : null);

	const selectGroups = $derived(groupField?.type === 'select');

	function seedFor(key: string): Record<string, unknown> {
		return selectGroups && key ? { [groupField!.name]: key } : {};
	}

	function toggleGroup(key: string) {
		const next = new Set(collapsedGroups);
		if (next.has(key)) next.delete(key);
		else next.add(key);
		face.config.collapsed_groups = [...next];
	}

	// browse: click a row to open, empties hidden. edit: click a value to change it, an explicit
	// Open button, empties shown as placeholders so they can be set
	const editMode = $derived(editable);
	const layout = $derived(face.config.layout === 'grid' ? 'grid' : 'list');
	const checkField = $derived(rows.checkField);
	const cardCheck = $derived(checkField ?? view.fields.find((f) => f.id === TODO_DONE) ?? null);
	const places = new RowPlaces(() => view, rows);
	const shows = (type: string) => rows.shown.some((f) => f.type === type);
	const openTodos = $derived.by(() => {
		const ctx = rows.createCtx;
		if (!ctx.tagGroupIds.includes('tag:todo')) return false;
		const done = view.fields.find((f) => f.id === TODO_DONE);
		return !done || ctx.fieldValues[done.name] !== true;
	});
	const addsHere = $derived(
		openTodos || (!!onNew && !rows.createCtx.tagGroupIds.includes('tag:todo'))
	);
	const lanes = $derived(rows.lanes);

	// cards carry a preview; rows don't
	$effect(() => {
		if (layout !== 'grid' || face.config.no_preview) return;
		const list = rows.rows;
		const sources = rows.sources;
		if (list.length === 0 || sources.length === 0) return;
		let live = true;
		previewCache.fetch(list, sources).then((p) => {
			if (live) previews = p;
		});
		return () => {
			live = false;
		};
	});

	// ── Loading ────────────────────────────────────────────────────────────────
	let reloadTimer: ReturnType<typeof setTimeout> | null = null;
	let lastSig: string | null = null;
	let lastFaceId: string | null = null;

	$effect(() => {
		const sig = rows.signature();
		const faceId = face.id;
		if (lastSig === null) {
			lastSig = sig;
			lastFaceId = faceId;
			return;
		}
		if (sig === lastSig) {
			lastFaceId = faceId;
			return;
		}
		const faceChanged = faceId !== lastFaceId;
		lastSig = sig;
		lastFaceId = faceId;
		if (reloadTimer) clearTimeout(reloadTimer);
		if (faceChanged) rows.load(true);
		else reloadTimer = setTimeout(() => rows.load(true), 100);
	});

	$effect(() => onSourceReconciled(() => rows.load(true)));

	onMount(() => {
		rows.load(!!returning);
		rows.init();
		return () => {
			if (reloadTimer) clearTimeout(reloadTimer);
			if (drag) cancelAnimationFrame(drag.frame);
			drag = null;
			stopListening();
		};
	});

	const visible = $derived(
		groupField && !dated
			? groups.reduce((n, g) => n + (collapsedGroups.has(g.key) ? 0 : g.items.length), 0)
			: rows.rows.length
	);

	async function showMore() {
		if (rows.loadingMore) return;
		shown = rows.rows.length + STEP;
		const box = listEl && groupField ? scrollBoxOf(listEl) : null;
		const edge = box?.getBoundingClientRect().top ?? 0;
		const held = box && items().find((el) => el.getBoundingClientRect().bottom > edge);
		const placeOf = (el: HTMLElement) => el.getBoundingClientRect().top + box!.scrollTop;
		const was = held ? placeOf(held) : 0;
		await rows.loadMore(STEP);
		await tick();
		if (!box || !held?.isConnected || getComputedStyle(box).overflowAnchor === 'auto') return;
		box.scrollTop += placeOf(held) - was;
	}

	function autoMore(node: HTMLElement) {
		const io = new IntersectionObserver(
			([entry]) => {
				const busy = dragId || groupDragKey || listEl?.querySelector('input:focus');
				if (entry.isIntersecting && !busy) void showMore();
			},
			{ root: scrollBoxOf(node), rootMargin: '1600px 0px' }
		);
		io.observe(node);
		return { destroy: () => io.disconnect() };
	}

	function chipAt(e: MouseEvent): HTMLElement | null {
		const lane = e.currentTarget as HTMLElement;
		for (const el of lane.querySelectorAll<HTMLElement>('.value.editable')) {
			const r = el.getBoundingClientRect();
			if (e.clientX >= r.left && e.clientX <= r.right) return el;
		}
		return null;
	}

	function onLaneClick(e: MouseEvent) {
		if (!editMode) return;
		const chip = chipAt(e);
		if (!chip || chip.contains(e.target as Node)) return;
		e.stopPropagation();
		chip.click();
	}

	function onLaneMove(e: PointerEvent) {
		(e.currentTarget as HTMLElement).style.cursor = editMode && chipAt(e) ? 'default' : '';
	}

	// ── Rename in place ────────────────────────────────────────────────────────
	let renamingId: string | null = $state(null);
	let renameDraft = $state('');
	let renameRange: [number, number] | null = null;

	function beginRename(row: MemberRow, span: HTMLElement) {
		renameRange = selectionIn(span, row.title);
		window.getSelection()?.removeAllRanges();
		renamingId = row.id;
		renameDraft = row.title;
	}

	function startRename(e: MouseEvent, row: MemberRow) {
		if (!editMode || openHow(e)) return;
		e.stopPropagation();
		beginRename(row, e.currentTarget as HTMLElement);
	}

	let renameTaken = $state(false);
	let renameToken = 0;
	$effect(() => {
		const draftNow = renameDraft;
		const target = rows.rows.find((r) => r.id === renamingId);
		const token = ++renameToken;
		renameTaken = false;
		if (!target || !draftNow.trim()) return;
		const timer = setTimeout(async () => {
			const taken = await rows.renameTaken(target, draftNow);
			if (token === renameToken) renameTaken = taken;
		}, 150);
		return () => clearTimeout(timer);
	});

	function commitRename() {
		const id = renamingId;
		renamingId = null;
		if (id && !renameTaken) rows.rename(id, renameDraft);
	}

	function onRenameKey(e: KeyboardEvent) {
		e.stopPropagation();
		if (e.key === 'Enter') {
			e.preventDefault();
			(e.currentTarget as HTMLInputElement).blur();
		} else if (e.key === 'Escape') {
			renamingId = null;
		}
	}

	function caretToEnd(e: MouseEvent) {
		const wrap = e.currentTarget as HTMLElement;
		if (e.target !== wrap) return;
		e.preventDefault();
		const input = wrap.querySelector('input')!;
		input.focus();
		input.setSelectionRange(input.value.length, input.value.length);
	}

	function renameFocus(node: HTMLInputElement) {
		restoreSelection(node, renameRange);
	}

	// ── Keyboard ───────────────────────────────────────────────────────────────
	// Arrows move between items (rows: up/down; cards: all four, a row at a time vertically),
	// Home/End jump, Enter opens, Space ticks the checkbox, Escape lets go. Any open menu or
	// popover owns the keyboard instead, as does any text field. With nothing focused, the first
	// list on the page takes the first arrow press and focuses its first (or last) item
	let listEl: HTMLDivElement | null = $state(null);
	let focusIdx = $state(-1);

	const ITEM = '[data-id].row, [data-id].card';

	function items(): HTMLElement[] {
		return Array.from(listEl?.querySelectorAll<HTMLElement>(ITEM) ?? []);
	}

	// the first row is selected on arrival, so the list reads as a place with a cursor in it
	let focusedOnce = false;
	$effect(() => {
		if (!autoFocus || rows.loading || focusedOnce || rows.rows.length === 0) return;
		focusedOnce = true;
		const a = document.activeElement as HTMLElement | null;
		const free = !a || a === document.body || !!a.closest('.view-body');
		if (!free || a?.closest('input, textarea, [contenteditable], .editor')) return;
		tick().then(() => focusItem(0));
	});

	// ── Reorder: drag a row (no handle) and the others make room; the row's own click is
	// swallowed once a drag happened so a drop never opens the note ────────────────────
	const DRAG_PX = 6;
	const EDGE_PX = 48;
	const SETTLE_MS = 180;

	type Slot = {
		el: HTMLElement;
		kind: 'row' | 'head' | 'new';
		group: string;
		mid: number;
		shift: number;
	};
	type Drag = {
		row: MemberRow;
		el: HTMLElement;
		group: string;
		cross: boolean;
		slots: Slot[];
		home: number;
		gap: number;
		h: number;
		mid: number;
		y0: number;
		y: number;
		scroller: HTMLElement;
		scroll0: number;
		frame: number;
	};

	let press: {
		row: MemberRow;
		el: HTMLElement;
		x: number;
		y: number;
		title: HTMLElement | null;
		side: boolean;
	} | null = null;
	let drag: Drag | null = null;
	let dragId: string | null = $state(null);
	let swallowClick = false;
	let downAt: { x: number; y: number } | null = null;

	function armReorder(e: PointerEvent, row: MemberRow) {
		if (!reorderable || dated || moveable || dragId || e.button !== 0 || layout === 'grid') return;
		if ((e.target as HTMLElement).closest('button, input, a, .value, .rename-wrap')) return;
		press = {
			row,
			el: e.currentTarget as HTMLElement,
			x: e.clientX,
			y: e.clientY,
			title: (e.target as HTMLElement).closest<HTMLElement>('.name.editable'),
			side: false
		};
		if (press.title) {
			press.title.dataset.selecting = '';
			document.body.classList.add('title-selecting');
		}
		window.addEventListener('pointermove', onReorderMove);
		window.addEventListener('pointerup', onReorderUp);
		window.addEventListener('pointercancel', onReorderCancel);
		window.addEventListener('keydown', onReorderKey, true);
	}

	function stopListening() {
		if (press?.title) {
			delete press.title.dataset.selecting;
			document.body.classList.remove('title-selecting');
		}
		press = null;
		window.removeEventListener('pointermove', onReorderMove);
		window.removeEventListener('pointerup', onReorderUp);
		window.removeEventListener('pointercancel', onReorderCancel);
		window.removeEventListener('keydown', onReorderKey, true);
	}

	function scrollerOf(el: HTMLElement): HTMLElement {
		for (let p = el.parentElement; p; p = p.parentElement) {
			const o = getComputedStyle(p).overflowY;
			if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
		}
		return document.scrollingElement as HTMLElement;
	}

	function startDrag(p: NonNullable<typeof press>, y: number) {
		if (!listEl) return;
		const all = Array.from(listEl.querySelectorAll<HTMLElement>('.group-head, .row'));
		const home = all.indexOf(p.el);
		if (home < 0) return;
		const slots: Slot[] = all
			.filter((el) => el !== p.el)
			.map((el) => {
				const r = el.getBoundingClientRect();
				const kind = el.classList.contains('group-head')
					? 'head'
					: el.classList.contains('new')
						? 'new'
						: 'row';
				return { el, kind, group: el.dataset.group ?? '', mid: r.top + r.height / 2, shift: 0 };
			});
		const r = p.el.getBoundingClientRect();
		const scroller = scrollerOf(listEl);
		drag = {
			row: p.row,
			el: p.el,
			group: p.el.dataset.group ?? '',
			cross: crossGroup && rows.memberOf(p.row, groupField!),
			slots,
			home,
			gap: home,
			h: r.height,
			mid: r.top + r.height / 2,
			y0: p.y,
			y,
			scroller,
			scroll0: scroller.scrollTop,
			frame: requestAnimationFrame(dragFrame)
		};
		dragId = p.row.id;
		(document.activeElement as HTMLElement | null)?.blur();
		window.getSelection()?.removeAllRanges();
	}

	function onReorderMove(e: PointerEvent) {
		if (drag) {
			drag.y = e.clientY;
			return;
		}
		const p = press;
		if (!p || p.side) return;
		const dx = Math.abs(e.clientX - p.x);
		const dy = Math.abs(e.clientY - p.y);
		if (Math.max(dx, dy) < DRAG_PX) return;
		if (dy > dx) startDrag(p, e.clientY);
		else p.side = true;
	}

	function dragFrame() {
		const d = drag;
		if (!d) return;
		if (!d.el.isConnected) {
			finishDrag(false);
			return;
		}
		const view =
			d.scroller === document.scrollingElement
				? { top: 0, bottom: window.innerHeight }
				: d.scroller.getBoundingClientRect();
		const over =
			d.y < view.top + EDGE_PX
				? d.y - view.top - EDGE_PX
				: d.y > view.bottom - EDGE_PX
					? d.y - view.bottom + EDGE_PX
					: 0;
		if (over)
			d.scroller.scrollTop +=
				Math.sign(over) * Math.ceil(Math.min(1, Math.abs(over) / EDGE_PX) * 16);
		const dy = d.y - d.y0 + d.scroller.scrollTop - d.scroll0;
		d.el.style.transform = `translate3d(0, ${dy}px, 0)`;
		const gap = gapFor(d, d.mid + dy);
		if (gap !== d.gap) {
			d.gap = gap;
			shiftSlots(d);
		}
		d.frame = requestAnimationFrame(dragFrame);
	}

	function fits(d: Drag, gap: number): boolean {
		if (gap < 0 || gap > d.slots.length) return false;
		const prev = d.slots[gap - 1];
		if (!prev) return d.slots[0]?.kind !== 'head';
		if (prev.kind === 'new') return false;
		return d.cross || prev.group === d.group;
	}

	function gapFor(d: Drag, centre: number): number {
		let raw = 0;
		while (raw < d.slots.length && d.slots[raw].mid < centre) raw++;
		for (let k = 0; k <= d.slots.length; k++) {
			if (fits(d, raw - k)) return raw - k;
			if (fits(d, raw + k)) return raw + k;
		}
		return d.home;
	}

	function shiftSlots(d: Drag) {
		d.slots.forEach((s, k) => {
			const shift = k >= d.gap && k < d.home ? d.h : k >= d.home && k < d.gap ? -d.h : 0;
			if (shift === s.shift) return;
			s.shift = shift;
			s.el.style.transform = shift ? `translate3d(0, ${shift}px, 0)` : '';
		});
	}

	// a drag's order is one undo step, together with any group it moved the row into
	function pushOrder(prevIds: string[], prevOrder: string[] | undefined, ids: string[]) {
		const apply = async (list: string[], order: string[] | undefined) => {
			rows.reorder(list);
			face.config.order = order;
		};
		history.push(view.id, {
			back: () => apply(prevIds, prevOrder),
			forward: () => apply(ids, ids)
		});
	}

	function drop(d: Drag) {
		const target = d.slots[d.gap - 1]?.group ?? d.group;
		const peers = d.slots.filter((s) => s.kind === 'row' && s.group === target);
		const above = d.slots.slice(0, d.gap).filter((s) => peers.includes(s)).length;
		const ids = rows.rows.map((r) => r.id).filter((id) => id !== d.row.id);
		const below = peers[above]?.el.dataset.id;
		const prev = peers[above - 1]?.el.dataset.id;
		const at = below ? ids.indexOf(below) : prev ? ids.indexOf(prev) + 1 : ids.length;
		ids.splice(at, 0, d.row.id);
		const prevIds = rows.rows.map((r) => r.id);
		const prevOrder = face.config.order ? [...(face.config.order as string[])] : undefined;
		const manual = isManualSort(face);
		if (!manual && target === d.group) return rows.offerManualSort(ids);
		history.group(view.id, () => {
			if (manual) {
				pushOrder(prevIds, prevOrder, ids);
				rows.reorder(ids);
				face.config.order = ids;
			}
			if (target !== d.group) writeGroup(rows.rows.find((r) => r.id === d.row.id) ?? d.row, target);
		});
	}

	async function finishDrag(commit: boolean) {
		stopListening();
		const d = drag;
		if (!d) return;
		drag = null;
		cancelAnimationFrame(d.frame);
		swallowClick = true;
		const from = d.el.getBoundingClientRect().top;
		for (const el of [d.el, ...d.slots.map((s) => s.el)]) {
			el.style.transition = 'none';
			el.style.transform = '';
		}
		if (commit && d.gap !== d.home) drop(d);
		await tick();
		const el = listEl?.querySelector<HTMLElement>(`.row[data-id="${CSS.escape(d.row.id)}"]`);
		if (el) {
			el.style.transition = 'none';
			el.style.transform = `translate3d(0, ${from - el.getBoundingClientRect().top}px, 0)`;
		}
		void listEl?.offsetHeight;
		for (const s of d.slots) s.el.style.transition = '';
		if (el) {
			el.style.transition = `transform ${SETTLE_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)`;
			el.style.transform = '';
		}
		setTimeout(() => {
			if (el) el.style.transition = '';
			if (dragId === d.row.id) dragId = null;
		}, SETTLE_MS);
	}

	function onReorderUp() {
		const p = press;
		if (!drag && p?.side) {
			swallowClick = true;
			if (p.title) beginRename(p.row, p.title);
		}
		finishDrag(true);
	}
	const onReorderCancel = () => finishDrag(false);

	function onReorderKey(e: KeyboardEvent) {
		if (e.key !== 'Escape' || !drag) return;
		e.stopPropagation();
		e.preventDefault();
		finishDrag(false);
	}

	function onListPointerDown(e: PointerEvent) {
		swallowClick = false;
		downAt = { x: e.clientX, y: e.clientY };
	}

	function onListClickCapture(e: MouseEvent) {
		const dragged =
			e.detail > 0 &&
			!!downAt &&
			Math.max(Math.abs(e.clientX - downAt.x), Math.abs(e.clientY - downAt.y)) >= DRAG_PX;
		downAt = null;
		if (!swallowClick && !dragged) return;
		swallowClick = false;
		e.stopPropagation();
		e.preventDefault();
	}

	// the cursor arriving takes over from the keyboard cursor: the focused row lets go so
	// the hover highlight is the only one
	function onListPointerMove() {
		if (dragId) return;
		const a = document.activeElement as HTMLElement | null;
		if (a && listEl?.contains(a) && a.matches('.row, .card')) a.blur();
	}

	function focusItem(i: number) {
		const els = items();
		if (els.length === 0) return;
		focusIdx = Math.max(0, Math.min(els.length - 1, i));
		els[focusIdx].focus({ preventScroll: true });
		els[focusIdx].scrollIntoView({ block: 'nearest' });
	}

	// how many cards share the first card's row: that's the vertical stride
	function perRow(): number {
		const els = items();
		if (els.length < 2) return 1;
		const top = els[0].offsetTop;
		let n = 1;
		while (n < els.length && els[n].offsetTop === top) n++;
		return n;
	}

	function keyboardBusy(): boolean {
		const a = document.activeElement as HTMLElement | null;
		if (a && (a.matches('input, textarea, select') || a.isContentEditable)) return true;
		return !!document.querySelector('.menu, .pop, .overlay, .ctx-menu, [role="dialog"]');
	}

	function onListKey(e: KeyboardEvent) {
		if (keyboardBusy() || renamingId) return;
		const id = items()[focusIdx]?.dataset.id;
		const row = rows.rows.find((r) => r.id === id);
		const grid = layout === 'grid';
		const stride = grid ? perRow() : 1;
		switch (e.key) {
			case 'ArrowDown':
				e.preventDefault();
				focusItem(focusIdx + stride);
				break;
			case 'ArrowUp':
				e.preventDefault();
				focusItem(focusIdx - stride);
				break;
			case 'ArrowRight':
				if (!grid) return;
				e.preventDefault();
				focusItem(focusIdx + 1);
				break;
			case 'ArrowLeft':
				if (!grid) return;
				e.preventDefault();
				focusItem(focusIdx - 1);
				break;
			case 'Home':
				e.preventDefault();
				focusItem(0);
				break;
			case 'End':
				e.preventDefault();
				focusItem(items().length - 1);
				break;
			case 'Enter':
				if (!row) return;
				e.preventDefault();
				onOpenRow?.(row.id);
				break;
			case ' ':
				if (!row || !checkField) return;
				e.preventDefault();
				if (rows.memberOf(row, checkField)) rows.toggle(row, checkField);
				break;
			case 'Escape':
				(document.activeElement as HTMLElement | null)?.blur();
				focusIdx = -1;
				break;
		}
	}

	// the page's first list catches an arrow press when nothing that uses arrows has focus:
	// the body, a scroller, a container clicked into. Otherwise the browser scrolls the page
	function onDocKey(e: KeyboardEvent) {
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		if (e.defaultPrevented || keyboardBusy()) return;
		const a = document.activeElement as HTMLElement | null;
		if (a && a !== document.body && a !== document.documentElement) {
			if (a.matches('button, a, [role="button"], [role="menuitem"], [tabindex="0"]')) return;
			if (a.closest('.list-face, .grid')) return;
		}
		const first = document.querySelector<HTMLElement>(`.content-area.active :is(${ITEM})`);
		if (!first || !listEl?.contains(first)) return;
		e.preventDefault();
		focusItem(e.key === 'ArrowDown' ? 0 : items().length - 1);
	}

	$effect(() => {
		document.addEventListener('keydown', onDocKey);
		return () => document.removeEventListener('keydown', onDocKey);
	});

	// ── Create: an inline row at the bottom, Enter to add ───────────────────────
	let newTitle = $state('');
	let newEl: HTMLInputElement | null = $state(null);
	let openSlot: string | null = $state(null);
	let creating = false;
	const pasted = new PastedImages();

	function startIn(key: string) {
		if (collapsedGroups.has(key)) toggleGroup(key);
		if (!onNew) void createNote('', true, seedFor(key));
		else if (selectGroups) onNew(groupField!, key || null);
		else onNew();
	}

	async function expandSlot(key: string) {
		openSlot = key;
		await tick();
		newEl?.focus();
	}

	async function createNote(title: string, open: boolean, values: Record<string, unknown> = {}) {
		if (creating) return;
		creating = true;
		try {
			const id = await rows.create(title, values, open ? [] : pasted.blobs);
			if (!id) return;
			newTitle = '';
			if (!open) pasted.clear();
			if (open) onOpenRow?.(id);
			else {
				await tick();
				newEl?.focus();
			}
		} finally {
			creating = false;
		}
	}

	// warn, never block: a title that already exists gets saved as "<name> 2"
	let titleTaken = $state(false);
	let takenTimer: ReturnType<typeof setTimeout> | null = null;
	$effect(() => {
		const title = newTitle.trim();
		if (takenTimer) clearTimeout(takenTimer);
		if (!title) {
			titleTaken = false;
			return;
		}
		takenTimer = setTimeout(async () => {
			const taken = await rows.titleTaken(title);
			if (newTitle.trim() === title) titleTaken = taken;
		}, 150);
	});

	function onNewKey(e: KeyboardEvent, values: Record<string, unknown>) {
		if (e.key === 'Enter') {
			e.preventDefault();
			if (newTitle.trim()) createNote(newTitle, false, values);
		} else if (e.key === 'Escape') {
			newTitle = '';
			pasted.clear();
			(e.currentTarget as HTMLInputElement).blur();
		} else if (e.key === 'Backspace' && !newTitle) {
			pasted.remove(pasted.items.length - 1);
		}
	}

	export function reload() {
		void rows.load(true);
	}
</script>

{#snippet addTo(g: { key: string; label: string })}
	{#if (selectGroups || g.key === newGroup) && !rows.loading && addsHere}
		<button
			class="add"
			type="button"
			tabindex="-1"
			aria-label="{checkField ? 'New todo' : 'New note'} in {g.label}"
			title={checkField ? 'New todo' : 'New note'}
			onclick={() => startIn(g.key)}
		>
			<span>New</span>
			<Plus size={14} strokeWidth={2} />
		</button>
	{/if}
{/snippet}

{#snippet groupTitle(g: { key: string; label: string })}
	{#if groupField && groupField.type === 'select' && g.key}
		<Pill field={groupField} value={g.key} filled />
	{:else}
		<span class="group-title">{g.label}</span>
	{/if}
{/snippet}

{#snippet newRow(g: { key: string } | null)}
	{#if onNew && !rows.loading && openTodos}
		<button class="row new" type="button" tabindex="-1" onclick={() => onNew()}>
			<span class="new-mark"><Plus size={16} strokeWidth={1.75} /></span>
			<span>{checkField ? 'New todo' : 'New note'}</span>
		</button>
	{:else if !rows.loading && openTodos}
		{@const values = g ? seedFor(g.key) : {}}
		<label class="row new">
			<span class="new-mark">
				{#if checkField}<span class="dashed"></span>{:else}<Plus
						size={16}
						strokeWidth={1.75}
					/>{/if}
			</span>
			<span class="new-field">
				<span class="new-ghost">{newTitle || (checkField ? 'New todo' : 'New note')}</span>
				<input
					class="new-input"
					class:taken={titleTaken}
					type="text"
					placeholder={checkField ? 'New todo' : 'New note'}
					bind:value={newTitle}
					bind:this={newEl}
					use:nameGuard
					onkeydown={(e) => onNewKey(e, values)}
					onpaste={(e) => pasted.take(e)}
					onblur={() => {
						if (!newTitle.trim() && !pasted.items.length) openSlot = null;
					}}
				/>
			</span>
			{#if pasted.items.length}
				<span class="new-pics">
					{#each pasted.items as pic, i (pic.url)}
						<button
							class="new-pic"
							type="button"
							tabindex="-1"
							title="Remove image"
							aria-label="Remove image"
							onmousedown={(e) => e.preventDefault()}
							onclick={() => pasted.remove(i)}
						>
							<img src={pic.url} alt="" />
						</button>
					{/each}
				</span>
			{/if}
			{#if newTitle.trim() && !titleTaken}
				<span class="new-hint"><CornerDownLeft size={12} strokeWidth={1.75} />to create</span>
			{/if}
			{#if g?.key && groupField}
				{#if lanes.inline.some((f) => f.id === groupField.id)}
					<span class="inline"><Pill field={groupField} value={g.key} /></span>
					<span class="spacer"></span>
				{:else}
					<span class="spacer"></span>
					<span class="values"><Pill field={groupField} value={g.key} /></span>
				{/if}
			{/if}
		</label>
	{/if}
{/snippet}

{#snippet moreRows()}
	{#key visible}
		<button class="more" type="button" disabled={rows.loadingMore} use:autoMore onclick={showMore}>
			<ChevronDown size={14} strokeWidth={1.75} />
			<span>{rows.loadingMore ? 'Loading' : `${rows.total - rows.rows.length} more`}</span>
		</button>
	{/key}
{/snippet}

{#if rows.error}
	<p class="error">{rows.error}</p>
{/if}

{#if layout === 'grid'}
	<div
		class="grid"
		role="list"
		bind:this={listEl}
		tabindex="-1"
		onkeydown={onListKey}
		onpointermove={onListPointerMove}
	>
		{#each groups as g (g.key)}
			{#if groupField}
				<div class="group-head" data-group={g.key}>
					<SectionHead
						title={g.label}
						count={g.items.length}
						collapsed={collapsedGroups.has(g.key)}
						onToggle={() => toggleGroup(g.key)}
					>
						{#snippet heading()}{@render groupTitle(g)}{/snippet}
						{#snippet trail()}{@render addTo(g)}{/snippet}
					</SectionHead>
				</div>
			{/if}
			{#if !collapsedGroups.has(g.key)}
				{#each g.items as row (row.id)}
					<NoteCard
						onFocus={() => (focusIdx = items().findIndex((el) => el.dataset.id === row.id))}
						{row}
						{rows}
						{editors}
						checkField={cardCheck}
						quiet
						tagged={shows('tags')}
						place={shows('folder') ? places.of(row) : null}
						date={shows('updated_at') || shows('created_at')
							? cardDate(view, face, row)
							: undefined}
						inline={lanes.inline}
						meta={lanes.meta}
						{editMode}
						body={face.config.no_preview ? 'none' : 'fixed'}
						preview={face.config.no_preview ? undefined : previews[row.id]}
						onOpen={onOpenRow}
						{moveable}
					/>
				{/each}
			{/if}
		{/each}
		{#if !rows.loading && openTodos}
			<button class="new-card" type="button" onclick={() => startIn('')}>
				<Plus size={16} strokeWidth={2} />
				<span>{checkField ? 'New todo' : 'New note'}</span>
			</button>
		{/if}
	</div>
	{#if !rows.loading && rows.rows.length === 0 && rows.query}
		<div class="empty">No matches</div>
	{:else if !limit && !rows.loading && rows.total > rows.rows.length}
		{@render moreRows()}
	{/if}
{:else}
	<div
		class="list-face"
		class:dated
		class:reordering={!!dragId}
		class:grouping={!!groupDragKey}
		bind:this={listEl}
		role="list"
		tabindex="-1"
		onkeydown={onListKey}
		onpointermove={onListPointerMove}
		onclickcapture={onListClickCapture}
		onpointerdowncapture={onListPointerDown}
	>
		{#each groups as g (g.key)}
			{@const open = dated || !collapsedGroups.has(g.key)}
			<div
				class="group"
				class:slotted={open && selectGroups && !onNew && openSlot !== g.key}
				class:dragging={groupDragKey === g.key}
				data-group={g.key}
			>
				{#if dated}
					{@const head = g.key ? dayHeading(g.key) : { label: g.label, sub: '' }}
					<div class="day-head" class:hot={!!dayState(g.items)}>
						<span>{head.label}</span>
						{#if head.sub}<small>{head.sub}</small>{/if}
					</div>
				{:else if groupField}
					<div class="group-head" data-group={g.key}>
						<SectionHead
							title={g.label}
							count={g.items.length}
							collapsed={!open}
							onToggle={() => toggleGroup(g.key)}
						>
							{#snippet heading()}{@render groupTitle(g)}{/snippet}
							{#snippet lead()}
								{#if selectGroups && reorderable}
									<span
										class="grip"
										role="presentation"
										title="Drag to reorder"
										onpointerdown={(e) => armGroupDrag(e, g.key)}
									>
										<GripVertical size={14} strokeWidth={1.75} />
									</span>
								{/if}
							{/snippet}
							{#snippet trail()}{#if onNew}{@render addTo(g)}{/if}{/snippet}
						</SectionHead>
					</div>
				{/if}
				{#if open}
					{#each g.items as row (row.id)}
						{@const member = checkField ? rows.memberOf(row, checkField) : false}
						{@const done = member && checkField ? checkDone(row, checkField) : false}
						<div
							class="row"
							class:done
							class:editable={editMode}
							class:lifted={dragId === row.id}
							role="listitem"
							data-id={row.id}
							data-group={g.key}
							data-leaving={rows.leaving.has(row.id) ? '' : undefined}
							tabindex="-1"
							draggable={moveable && renamingId !== row.id}
							out:leave={{ mode: 'row' }}
							ondragstart={(e) =>
								startMove(e, { kind: 'doc', id: row.id }, row.title || 'untitled')}
							ondragend={endMove}
							onpointerdown={(e) => armReorder(e, row)}
							onclick={(e) => onOpenRow?.(row.id, openHow(e))}
							onauxclick={(e) => {
								if (e.button === 1) onOpenRow?.(row.id, true);
							}}
							onfocus={(e) => (focusIdx = items().indexOf(e.currentTarget))}
							oncontextmenu={(e) => editors.menu(e, row.id)}
						>
							{#if row.document_type === 'pdf'}
								<span class="row-type" title="PDF"><PdfIcon size={16} /></span>
							{/if}
							{#if checkField && isStatusField(checkField)}
								{@const sv = statusOf(row, checkField)}
								<button
									class="check status"
									type="button"
									tabindex="-1"
									aria-label="Change status"
									title={sv}
									onclick={(e) => {
										e.stopPropagation();
										editors.edit(row, checkField, e.currentTarget as HTMLElement);
									}}
								>
									<StatusIcon
										kind={statusKind(checkField, sv)}
										color={statusColor(checkField, sv)}
										size={16}
									/>
								</button>
							{:else if checkField && member}
								<button
									class="check"
									class:done
									type="button"
									tabindex="-1"
									role="checkbox"
									aria-checked={done}
									aria-label={done ? 'Mark not done' : 'Mark done'}
									onclick={(e) => {
										e.stopPropagation();
										rows.toggle(row, checkField);
									}}
								>
									<span class="box"><Check size={12} strokeWidth={3} /></span>
								</button>
							{:else if checkField}
								<span
									class="check inert"
									title={member ? "This folder doesn't store metadata in its files" : 'Not a todo'}
								>
									<span class="box"></span>
								</span>
							{/if}
							{#if renamingId === row.id}
								<span
									class="name rename-wrap"
									role="presentation"
									onclick={(e) => e.stopPropagation()}
									onmousedown={caretToEnd}
								>
									<span class="rename-ghost">{renameDraft || ' '}</span>
									<input
										class="rename"
										class:invalid={renameTaken}
										title={renameTaken
											? 'A note with this name is already in this folder.'
											: undefined}
										bind:value={renameDraft}
										use:renameFocus
										use:nameGuard
										onblur={commitRename}
										onkeydown={onRenameKey}
										spellcheck="false"
									/>
								</span>
							{:else}
								<span
									class="name"
									class:editable={editMode}
									role="presentation"
									onclick={(e) => startRename(e, row)}
								>
									{@html highlightTitle(
										row.title || 'untitled',
										rows.searchHits[row.id]?.match_indices ?? []
									)}
								</span>
							{/if}
							{#if rows.onToday(row)}<TodayMark />{/if}
							<SharedMark sharing={rows.sharing(row)} />
							<span
								class="inline"
								role="presentation"
								onclick={onLaneClick}
								onpointermove={onLaneMove}
							>
								<RowChips
									{row}
									fields={besideDay(lanes.inline, row)}
									unfolded={unfolded.has(row.id)}
									onSubtasks={() => toggleSubtasks(row.id)}
									{rows}
									{editMode}
									onEdit={(r, f, a) => editors.edit(r, f, a)}
									onTags={(r, a) => editors.tags(r, a)}
								/>
							</span>
							<span class="spacer"></span>
							<span
								class="values"
								role="presentation"
								onclick={onLaneClick}
								onpointermove={onLaneMove}
							>
								<RowChips
									{row}
									fields={besideDay(lanes.meta, row)}
									unfolded={unfolded.has(row.id)}
									onSubtasks={() => toggleSubtasks(row.id)}
									{rows}
									{editMode}
									onEdit={(r, f, a) => editors.edit(r, f, a)}
									onTags={(r, a) => editors.tags(r, a)}
								/>
							</span>
							{#if dated && !shows('folder')}
								{@const place = places.of(row)}
								{#if place?.project}
									<span class="in-project">
										{#if place.emoji}<span>{place.emoji}</span>{/if}{place.label}
									</span>
								{/if}
							{/if}
							<button
								class="row-btn"
								type="button"
								tabindex="-1"
								aria-label="Open to the side"
								title="Open to the side"
								onclick={(e) => {
									e.stopPropagation();
									e.currentTarget.closest<HTMLElement>('.row')?.focus();
									onOpenRow?.(row.id, 'side');
								}}
							>
								<PanelRight size={14} strokeWidth={1.75} />
							</button>
						</div>
						{#if unfolded.has(row.id) && row.subtasks && !done}<Subtasks {row} {rows} />{/if}
					{/each}
					{#if !onNew && g.key === newGroup}
						{@render newRow(null)}
					{:else if !onNew && selectGroups && !rows.loading && openTodos}
						{#if openSlot === g.key}
							{@render newRow(g)}
						{:else}
							<button
								class="slot"
								type="button"
								tabindex="-1"
								aria-label="New todo in {g.label}"
								title="New todo"
								onclick={() => expandSlot(g.key)}
							>
								<Plus size={14} strokeWidth={2} />
							</button>
						{/if}
					{/if}
				{/if}
			</div>
		{/each}

		{#if newGroup === null && (!selectGroups || groups.length === 0)}
			{@render newRow(null)}
		{/if}

		{#if !rows.loading && rows.rows.length === 0 && rows.query}
			<div class="empty">No matches</div>
		{:else if !limit && !rows.loading && rows.total > rows.rows.length}
			{@render moreRows()}
		{/if}
	</div>
{/if}

<RowEditors bind:this={editors} {view} {rows} onOpen={onOpenRow} />

<style>
	.error {
		margin: 0 24px 12px;
		padding: 8px 12px;
		font-size: 12px;
		color: var(--color-accent);
		background: var(--error-bg);
		border-radius: var(--radius-ui);
	}

	.list-face {
		margin: 0 24px;
		font-family: var(--font-ui);
		font-size: 13px;
		outline: none;
	}

	.grid {
		outline: none;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(calc(260px * var(--view-zoom, 1)), 1fr));
		gap: 12px;
		margin: 0 24px;
		font-family: var(--font-ui);
	}

	/* a card-shaped create button that sits last */
	.new-card {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 7px;
		min-height: 120px;
		border: 1px dashed var(--color-border);
		border-radius: 8px;
		background: transparent;
		font: inherit;
		font-family: var(--font-ui);
		font-size: 13px;
		color: var(--color-ui-muted);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.new-card:hover {
		background: var(--row-hover-bg, rgba(127, 127, 127, 0.06));
		color: var(--color-text-primary);
	}

	.group {
		--subtask-indent: 42px;
	}

	.row {
		position: relative;
		display: flex;
		align-items: center;
		gap: calc(12px * var(--view-zoom, 1));
		height: calc(36px * var(--view-zoom, 1));
		margin: 0 -10px;
		padding: 0 10px;
		border-radius: 8px;
		cursor: pointer;
		transition: background-color 80ms ease;
	}

	.row > :global(*),
	.group-head > :global(*),
	.day-head,
	.new-card,
	.slot,
	.empty,
	.more {
		zoom: var(--view-zoom, 1);
	}

	.dated {
		--day: 92px;
	}

	.dated .group {
		position: relative;
		padding: 8px 0 8px calc((var(--day) + 22px) * var(--view-zoom, 1));
	}

	.dated .group + .group {
		border-top: 1px solid var(--color-border);
	}

	.day-head {
		position: absolute;
		top: 16px;
		left: 0;
		width: var(--day);
		font-size: 13px;
		font-weight: 600;
		line-height: 20px;
		color: var(--color-text-primary);
	}

	.day-head small {
		display: block;
		font-size: 12px;
		font-weight: 400;
		line-height: 16px;
		color: var(--color-ui-muted);
	}

	.day-head.hot span {
		color: var(--error-fg);
	}

	.dated .group:has(small) {
		min-height: calc(47px * var(--view-zoom, 1) + 16px);
		box-sizing: border-box;
	}

	.dated > .row.new {
		margin-left: calc((var(--day) + 22px) * var(--view-zoom, 1) - 10px);
	}

	.in-project {
		display: inline-flex;
		flex-shrink: 0;
		align-items: center;
		gap: 6px;
		margin-left: 10px;
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	@media (max-width: 640px) {
		.dated {
			--day: 74px;
		}

		.dated .group {
			padding-left: calc((var(--day) + 14px) * var(--view-zoom, 1));
		}

		.dated > .row.new {
			margin-left: calc((var(--day) + 14px) * var(--view-zoom, 1) - 10px);
		}
	}

	.group-head {
		margin-top: 22px;
	}

	.group:first-child .group-head {
		margin-top: 4px;
	}

	.slotted + .group .group-head {
		margin-top: 12px;
	}

	.group-title {
		font-size: 13px;
		font-weight: 600;
		color: var(--color-text-primary);
	}

	.grip {
		display: inline-flex;
		align-items: center;
		width: 14px;
		margin-left: -18px;
		color: var(--color-ui-muted);
		opacity: 0;
		cursor: grab;
		transition: opacity 80ms ease;
	}

	.group-head:hover .grip {
		opacity: 0.7;
	}

	.group-head .grip:hover {
		opacity: 1;
	}

	.list-face.grouping,
	.list-face.grouping .grip {
		cursor: grabbing;
		user-select: none;
	}

	.group {
		transition: opacity 100ms ease;
	}

	.group.dragging {
		opacity: 0.6;
	}

	.grid .group-head {
		grid-column: 1 / -1;
		margin-top: 8px;
	}

	.add {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		height: 24px;
		margin: 0 -7px 0 -8px;
		padding: 0 7px 0 9px;
		border: 0;
		border-radius: 6px;
		background: transparent;
		font: inherit;
		font-size: 13px;
		color: var(--color-ui-muted);
		cursor: pointer;
		transition: color 80ms ease;
	}

	.add:hover {
		color: var(--color-text-primary);
		background: var(--chip-bg);
	}

	/* while a row is carried the others slide out of its way; the carried one rides above */
	.list-face.reordering .row,
	.list-face.reordering .group-head {
		transition: transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
	}

	.list-face.reordering,
	.list-face.reordering .row {
		cursor: grabbing;
		user-select: none;
	}

	.list-face.reordering .row:not(.lifted) {
		background: transparent;
	}

	.list-face.reordering .row.lifted {
		position: relative;
		z-index: 2;
		transition: none;
		background: var(--color-bg);
		box-shadow: var(--menu-shadow);
	}

	.row:hover,
	.row:focus {
		background: var(--row-hover-bg, rgba(127, 127, 127, 0.06));
		outline: none;
	}

	.row:focus-visible {
		background: var(--chip-bg);
	}

	.row:hover,
	.row:focus {
		border-top-right-radius: 0;
		border-bottom-right-radius: 0;
	}

	.row:hover::before,
	.row:focus::before {
		content: '';
		position: absolute;
		top: 0;
		bottom: 0;
		left: 100%;
		width: calc(26px * var(--view-zoom, 1));
		border-radius: 0 8px 8px 0;
		background: inherit;
	}

	.check,
	.new-mark {
		flex: 0 0 auto;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 20px;
		color: var(--color-ui-muted);
	}

	.check {
		align-self: stretch;
		padding: 0;
		border: 0;
		background: transparent;
		cursor: pointer;
	}

	/* a real checkbox: hollow until done, then filled with the accent */
	.box {
		box-sizing: border-box;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 18px;
		height: 18px;
		border: 1.5px solid var(--color-ui-muted);
		border-radius: 5px;
		color: transparent;
		transition:
			background-color 100ms ease,
			border-color 100ms ease,
			color 100ms ease;
	}

	.check:hover .box {
		border-color: var(--color-text-secondary);
	}

	/* a note outside the checkbox's unit keeps the slot, but the box is only a trace */
	.check.inert {
		cursor: default;
	}

	.check.status {
		cursor: pointer;
	}

	.check.inert .box {
		border-color: var(--color-border);
		opacity: 0.55;
	}

	.check.done .box {
		background: var(--color-accent);
		border-color: var(--color-accent);
		color: #fff;
	}

	.row.done .name {
		color: var(--color-ui-muted);
		text-decoration: line-through;
		text-decoration-color: var(--color-border);
	}

	.name {
		flex: 0 1 auto;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		font-size: 14px;
		letter-spacing: -0.005em;
		color: var(--color-text-primary);
	}

	.name.editable {
		line-height: 20px;
		padding: 8px 12px 8px 0;
		margin: -8px -12px -8px 0;
		cursor: text;
	}

	:global(body.title-selecting *) {
		user-select: none;
	}

	:global(body.title-selecting [data-selecting]),
	:global(body.title-selecting [data-selecting] *) {
		user-select: text;
	}

	.name.rename-wrap {
		padding: 6px 12px 6px 0;
		margin: -6px -12px -6px 0;
	}

	.row.editable .check,
	.row.editable :global(.value.editable) {
		cursor: default;
	}

	.name :global(mark) {
		background: var(--search-mark-bg, rgba(255, 200, 0, 0.35));
		color: inherit;
		border-radius: 2px;
	}

	/* the input is stacked on a ghost of its own text, so it is exactly as wide as what it says
	   and nothing after it moves while you type */
	.name.rename-wrap {
		display: inline-grid;
		grid-template-columns: minmax(0, max-content);
		max-width: 100%;
		cursor: text;
	}

	.rename-ghost,
	.rename {
		grid-area: 1 / 1;
		font: inherit;
		line-height: 20px;
		letter-spacing: -0.005em;
		white-space: pre;
	}

	.rename-ghost {
		visibility: hidden;
		overflow: hidden;
	}

	.rename {
		width: 0;
		min-width: 100%;
		box-sizing: border-box;
		border: 0;
		padding: 0;
		background: transparent;
		color: var(--color-text-primary);
		outline: none;
	}

	/* what the note is: pills right after the title, clipped before the title is */
	.inline {
		flex: 0 1 auto;
		align-self: stretch;
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
	}

	.spacer {
		flex: 1 1 0;
		min-width: 12px;
	}

	/* when and how much: content-sized, packed right */
	.values {
		flex: 0 0 auto;
		align-self: stretch;
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 12px;
		max-width: 50%;
		overflow: hidden;
		white-space: nowrap;
	}

	/* out past the row's end, so its last column lines up with the headers above */
	.row-type {
		position: absolute;
		top: 50%;
		right: calc(100% - 10px);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 36px;
		height: 36px;
		transform: translateY(-50%);
		color: var(--color-ui-muted);
		pointer-events: none;
	}

	.row-btn {
		position: absolute;
		top: 50%;
		left: calc(100% - 10px);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 36px;
		height: 36px;
		padding: 0;
		border: 0;
		border-radius: 6px;
		transform: translateY(-50%);
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
		opacity: 0;
		transition:
			opacity 80ms ease,
			color 80ms ease;
	}

	.row:hover .row-btn,
	.row:focus .row-btn,
	.row:focus-within .row-btn {
		opacity: 1;
	}

	.row-btn:hover {
		color: var(--color-text-primary);
	}

	/* the inline add row: a dashed mark and a bare input that reads as the next row */
	.row.new {
		cursor: text;
	}

	.row.new:hover {
		background: transparent;
	}

	button.row.new {
		width: calc(100% + 20px);
		border: 0;
		background: transparent;
		font: inherit;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	button.row.new:hover {
		color: var(--color-text-primary);
	}

	/* the draft mark is the checkbox's ghost: same size, same corner, dashed */
	/* the draft mark is a row's checkbox, just quieter */
	.dashed {
		box-sizing: border-box;
		width: 18px;
		height: 18px;
		border: 1.5px solid var(--color-border);
		border-radius: 5px;
	}

	.row.new:focus-within .dashed {
		border-color: var(--color-ui-muted);
	}

	.slot {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		height: 26px;
		margin-top: 2px;
		padding: 0;
		border: 0;
		border-radius: 7px;
		background: var(--chip-bg);
		color: var(--color-ui-muted);
		opacity: 0;
		cursor: pointer;
		transition: opacity 80ms ease;
	}

	.slot:hover {
		opacity: 1;
	}

	.list-face.reordering .slot {
		opacity: 0;
	}

	/* the draft's group pill is row-sized, like the pills RowChips draws */
	.row.new :global(.pill) {
		height: 22px;
		padding-top: 0;
		padding-bottom: 0;
		line-height: 22px;
		font-size: 12px;
	}

	.new-field {
		position: relative;
		display: inline-flex;
		align-items: center;
		min-width: 0;
		height: 100%;
	}

	.new-ghost {
		padding-right: 2px;
		font-size: 14px;
		white-space: pre;
		visibility: hidden;
	}

	.new-pics {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex-shrink: 0;
	}

	.new-pic {
		width: 20px;
		height: 20px;
		padding: 0;
		border: 1px solid var(--color-border);
		border-radius: 4px;
		background: var(--chip-bg);
		overflow: hidden;
		cursor: pointer;
	}

	.new-pic img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.new-pic:hover img {
		opacity: 0.5;
	}

	.new-hint {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex-shrink: 0;
		font-size: 12px;
		color: var(--color-ui-dulled);
	}

	.new-input {
		position: absolute;
		inset: 0;
		width: 100%;
		padding: 0;
		border: 0;
		background: transparent;
		font: inherit;
		font-size: 14px;
		color: var(--color-text-primary);
		outline: none;
	}

	.new-input::placeholder {
		color: var(--color-ui-muted);
	}

	.rename.invalid,
	.new-input.taken {
		text-decoration: underline;
		text-decoration-color: var(--error-fg);
		text-underline-offset: 3px;
	}

	.empty {
		margin: 0 24px;
		padding: 28px 14px;
		text-align: center;
		font-family: var(--font-ui);
		color: var(--color-ui-muted);
	}

	/* the tail of the list reads as one more quiet row: a chevron where the checkbox would
	   be, the count where the title would be */
	.more {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 6px;
		width: calc(100% + 20px);
		height: 32px;
		margin: 0 -10px;
		padding: 0 10px;
		border: 0;
		border-radius: 8px;
		background: transparent;
		font: inherit;
		font-family: var(--font-ui);
		font-size: 12.5px;
		color: var(--color-ui-dulled);
		cursor: pointer;
		transition:
			background-color 80ms ease,
			color 80ms ease;
	}

	.more :global(svg) {
		flex-shrink: 0;
	}

	.more:hover:not(:disabled) {
		background: var(--row-hover-bg, rgba(127, 127, 127, 0.06));
		color: var(--color-text-secondary);
	}

	.more:disabled {
		cursor: default;
	}
</style>
