<script lang="ts" module>
	type Waiting = { node: Element; mount: () => void };
	let waiting: Waiting[] = [];
	let draining = false;

	function distance(node: Element): number {
		const box = node.getBoundingClientRect();
		return Math.max(0, -box.bottom, box.top - innerHeight);
	}

	function drain() {
		const ranked = waiting
			.filter((w) => w.node.isConnected)
			.map((w) => ({ ...w, away: distance(w.node) }))
			.sort((a, b) => a.away - b.away);
		const seen = ranked.filter((w) => w.away === 0).length;
		for (const { mount } of ranked.splice(0, Math.max(1, seen))) mount();
		waiting = ranked;
		if (waiting.length) requestAnimationFrame(drain);
		else draining = false;
	}

	function queueMount(node: Element, mount: () => void) {
		waiting.push({ node, mount });
		if (draining) return;
		draining = true;
		requestAnimationFrame(drain);
	}

	const PENDING_HEIGHT = 180;
	export const SLIM_HEIGHT = 46;
	const heights = new Map<string, number>();

	export const heightOf = (id: string) => heights.get(id);

	export function typicalHeight(): number {
		if (heights.size < 5) return PENDING_HEIGHT;
		let sum = 0;
		for (const h of heights.values()) sum += h;
		return Math.round(sum / heights.size);
	}

	export function scrollerOf(node: Element): Element | null {
		for (let el = node.parentElement; el; el = el.parentElement) {
			const flow = getComputedStyle(el).overflowY;
			if (flow === 'auto' || flow === 'scroll') return el;
		}
		return null;
	}
</script>

<script lang="ts">
	import { byKeyboard, focusItem, itemKey } from '#lib/focus.js';
	import { TODO, type MemberRow } from '#lib/models/View.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import Doc, { type AnyDoc } from '#lib/models/Doc.js';
	import DocumentEditor from '../editor/DocumentEditor.svelte';
	import {
		ArrowUpRight,
		Check,
		CircleCheckBig,
		Cloud,
		GripVertical,
		Maximize2,
		PanelRight
	} from '@lucide/svelte';
	import { tick, untrack, type Snippet } from 'svelte';
	import ScrollThumb from '../ui/ScrollThumb.svelte';
	import SharedMark from '../ui/SharedMark.svelte';
	import TodayMark from '../ui/TodayMark.svelte';
	import type { Sharing } from '#lib/services/cloudStatus.svelte.js';
	import catAwake from '#assets/art/cat-awake.txt?raw';
	import { flushAll } from '#lib/services/platform.js';
	import { startMove, endMove } from '#lib/views/move.svelte.js';
	import { openHow, type Place } from '#lib/views/FaceRows.svelte.js';
	import { formatDateCompact, isStampTitle } from '#lib/views/dateFormat.js';
	import type { SearchResult } from '#lib/services/search.js';
	import { highlightTitle, SNIPPET_MARK_START, SNIPPET_MARK_END } from '#lib/util/dom.js';

	let {
		row,
		hit,
		tint = '',
		place = null,
		tags = [],
		sharing = null,
		onToday = false,
		date,
		done = null,
		slim = false,
		values,
		onToggle,
		onBody,
		moveable = false,
		editor,
		settings,
		active,
		warm,
		estimate = PENDING_HEIGHT,
		zoom = 1,
		onActivate,
		onClose,
		onSettled,
		onOpen,
		onMenu,
		onChanged,
		ghost
	}: {
		row: MemberRow;
		hit?: SearchResult;
		tint?: string;
		place?: Place | null;
		tags?: string[];
		sharing?: Sharing | null;
		onToday?: boolean;
		date: string | number;
		done?: boolean | null;
		slim?: boolean;
		values?: Snippet;
		onToggle?: () => void;
		onBody?: (blank: boolean) => void;
		moveable?: boolean;
		editor: EditorState;
		settings: SettingsState;
		active: boolean;
		warm?: Promise<AnyDoc>;
		estimate?: number;
		zoom?: number;
		onActivate: () => void;
		onClose: () => void;
		onSettled?: () => void;
		onOpen?: (rowId: string, newTab?: boolean | 'side') => void;
		onMenu?: (e: MouseEvent) => void;
		onChanged?: () => void;
		ghost?: { origin: () => HTMLElement | null; instant: boolean; onDone: () => void };
	} = $props();

	let el: HTMLElement | null = $state(null);
	let near = $state(untrack(() => !!warm));
	let innerH = $state(0);
	const CLAMP = 300;
	const tall = $derived(innerH > CLAMP + 40);
	let bodyEl: HTMLElement | null = $state(null);
	let tab: TabState | null = $state(null);
	let failed = $state(false);

	$effect(() => {
		const node = el;
		if (!node) return;
		const io = new IntersectionObserver(
			([entry]) => {
				if (!entry.isIntersecting) return;
				queueMount(node, () => (near = true));
				io.disconnect();
			},
			{ root: scrollerOf(node), rootMargin: '1200px 0px' }
		);
		io.observe(node);
		return () => io.disconnect();
	});

	const mounted = $derived(near || active);

	const IMAGE_WAIT = 1500;
	const known = untrack(() => heights.get(row.id));
	const floor = untrack(() => (ghost ? null : (known ?? estimate)));
	let laid = $state(false);

	const ROOM = 40;
	const WIDER = 28;
	const TALLEST = 0.6;
	const LIFT_MS = 175;
	const LIFT_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
	const DROP_MS = 150;
	const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
	let layerEl: HTMLElement | null = $state(null);
	let cardEl: HTMLElement | null = $state(null);
	let docEditor: DocumentEditor | null = $state(null);
	let lifted = $state(false);
	let carrying = $state(false);
	const up = $derived(lifted && (active || !!ghost));
	const thin = $derived(slim && !active && !lifted && !ghost);
	let held = $state(0);
	let frame = $state({ top: 0, left: 0, width: 0, max: 0 });
	let landing: { anchor: number; head: number } | 'title' | null = null;
	let moving: Animation | null = null;
	let rest: DOMRect | null = null;
	let dialog: DOMRect | null = null;
	let covered: HTMLElement | null = null;
	let gap: { left: number; top: number; width: number; height: number } | null = $state(null);
	let formatBar = $state(true);

	const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

	function growFrom(from: DOMRect, to: DOMRect) {
		const right = to.width - from.width / zoom;
		const bottom = to.height - from.height / zoom;
		moving?.cancel();
		moving = cardEl!.animate(
			[
				{
					transformOrigin: '0 0',
					transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${zoom})`,
					clipPath: `inset(0px ${right}px ${bottom}px 0px round 8px)`
				},
				{
					transformOrigin: '0 0',
					transform: 'none',
					clipPath: 'inset(-60px -60px -60px -60px round 20px)'
				}
			],
			{ duration: still() ? 0 : LIFT_MS, easing: LIFT_EASE }
		);
		moving.finished.catch(() => {});
	}

	function shrinkTo(to: DOMRect, from: DOMRect) {
		const away = {
			transformOrigin: '0 0',
			transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${zoom})`,
			width: `${to.width / zoom}px`,
			height: `${to.height / zoom}px`,
			borderRadius: '8px',
			overflow: 'hidden'
		};
		const home = {
			transformOrigin: '0 0',
			transform: 'none',
			width: `${from.width}px`,
			height: `${from.height}px`,
			borderRadius: '20px',
			overflow: 'hidden'
		};
		moving?.cancel();
		moving = cardEl!.animate([home, away], {
			duration: still() ? 0 : DROP_MS,
			easing: EASE,
			fill: 'forwards'
		});
		return moving.finished.catch(() => {});
	}

	function uncover() {
		if (covered) covered.style.visibility = '';
		covered = null;
		gap = null;
	}

	function cover(source: HTMLElement, from: DOMRect, area: DOMRect) {
		if (!source.matches('.card')) return false;
		covered = source;
		source.style.visibility = 'hidden';
		if (from.height >= 90 && from.width >= 190)
			gap = {
				left: from.left - area.left,
				top: from.top - area.top,
				width: from.width,
				height: from.height
			};
		return true;
	}

	async function contentReady() {
		for (let tries = 0; tries < 60 && active; tries++) {
			if (bodyEl?.querySelector('.block-list')) return;
			await new Promise(requestAnimationFrame);
		}
	}

	async function fit(page: Element) {
		if (!el || !cardEl) return;
		const area = page.getBoundingClientRect();
		const width = Math.min(el.getBoundingClientRect().width + WIDER, area.width - 32);
		const max = Math.min(Math.max(area.height * TALLEST, 320), area.height - ROOM * 2);
		frame = { ...frame, left: (area.width - width) / 2, width, max };
		await tick();
		if (!cardEl) return;
		const spare = (area.height - cardEl.offsetHeight) / 2;
		frame = { ...frame, top: Math.max(ROOM, Math.min(spare, area.height * 0.2)) };
		await tick();
	}

	$effect(() => {
		const page = up && active ? layerEl?.parentElement : null;
		if (!page) return;
		let first = true;
		const watch = new ResizeObserver(() => {
			if (!first) void fit(page);
			first = false;
		});
		watch.observe(page);
		return () => watch.disconnect();
	});

	async function lift() {
		if (ghost) await contentReady();
		const page = el?.closest('.view-page, .folder-page, .home, .today, .shared-page');
		if (!page || !el || !layerEl || !cardEl || lifted || !active) return;
		const source = ghost && !ghost.instant ? ghost.origin() : null;
		const from = rest ?? (source ?? cardEl).getBoundingClientRect();
		rest = null;
		const area = page.getBoundingClientRect();
		held = from.height;
		lifted = true;
		if (!ghost) el.style.height = `${held}px`;
		page.appendChild(layerEl);
		await fit(page);
		if (!cardEl || !active) return;
		if (!ghost || source) {
			const swapped = !!source && cover(source, from, area);
			growFrom(from, cardEl.getBoundingClientRect());
			if (source && !swapped && !still())
				cardEl.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 90 });
		}
		void land();
	}

	async function land() {
		const at = landing;
		landing = null;
		if (at === 'title') {
			cardEl?.querySelector<HTMLInputElement>('.title-input')?.focus();
			return;
		}
		for (let tries = 0; tries < 20 && active; tries++) {
			if (bodyEl?.querySelector('.block-host [contenteditable="true"]')) break;
			await new Promise(requestAnimationFrame);
		}
		if (!active) return;
		formatBar = !at || at.anchor === at.head;
		await tick();
		const long = !!bodyEl && bodyEl.scrollHeight > bodyEl.clientHeight;
		if (!at && !ghost && !long) return docEditor?.focusEnd();
		await docEditor?.select(at ?? { anchor: 0, head: 0 });
		if (at) return showTitle();
		for (let i = 0; i < 3 && active && bodyEl; i++) {
			bodyEl.scrollTop = 0;
			await new Promise(requestAnimationFrame);
		}
	}

	function showTitle() {
		const caret = getSelection();
		if (!bodyEl?.scrollTop || !caret?.rangeCount) return;
		const range = caret.getRangeAt(0);
		const line =
			range.getClientRects()[0] ?? range.startContainer.parentElement?.getBoundingClientRect();
		if (!line || !bodyEl.contains(range.startContainer)) return;
		const below = line.bottom - bodyEl.getBoundingClientRect().top + bodyEl.scrollTop;
		if (below < bodyEl.clientHeight) bodyEl.scrollTop = 0;
	}

	async function drop() {
		if (!lifted || !el || !cardEl || !layerEl) return;
		if (layerEl.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
		getSelection()?.removeAllRanges();
		if (bodyEl) bodyEl.scrollTop = 0;
		const from = dialog ?? cardEl.getBoundingClientRect();
		await tick();
		if (active || !el || !cardEl) return;
		if (ghost) return void settleBack(from);
		const slot = el.getBoundingClientRect();
		const width = cardEl.style.width;
		if (zoom !== 1) cardEl.style.width = `${slot.width / zoom}px`;
		const height = (slim ? SLIM_HEIGHT : cardEl.getBoundingClientRect().height) * zoom;
		cardEl.style.width = width;
		if (Math.abs(height - slot.height) >= 1 && !still()) {
			el.animate([{ height: `${slot.height}px` }, { height: `${height}px` }], {
				duration: DROP_MS,
				easing: EASE
			});
		}
		held = height;
		await shrinkTo(new DOMRect(slot.x, slot.y, slot.width, height), from);
		if (active || !el || !layerEl) return;
		el.appendChild(layerEl);
		lifted = false;
		held = 0;
		moving?.cancel();
		moving = null;
		if (byKeyboard() && document.activeElement === document.body) focusItem(cardEl);
	}

	async function settleBack(from: DOMRect) {
		uncover();
		const to = ghost!.origin()?.getBoundingClientRect();
		const duration = still() ? 0 : DROP_MS;
		const fade = cardEl!.animate([{ opacity: 1 }, { opacity: 1, offset: 0.4 }, { opacity: 0 }], {
			duration,
			fill: 'forwards'
		});
		if (to) await shrinkTo(to, from);
		else await fade.finished.catch(() => {});
		ghost?.onDone();
	}

	function hasText(list: Element): boolean {
		return (
			!!(list.textContent ?? '').replace(/\u200b/g, '').trim() ||
			!!list.querySelector('img, video, audio, canvas, table, hr, input, iframe, pre')
		);
	}

	function close() {
		const list = bodyEl?.querySelector('.doc-editor > .editor > .block-list');
		if (list && done !== null) onBody?.(!hasText(list));
		dialog = cardEl?.getBoundingClientRect() ?? null;
		onClose();
	}

	$effect(() => {
		if (active) untrack(() => void lift());
		else untrack(() => void drop());
	});

	$effect(() => {
		const layer = layerEl;
		return () => {
			uncover();
			layer?.remove();
		};
	});

	async function onCardClick(e: MouseEvent) {
		const target = e.target as Element;
		if (active || lifted || !isNote || e.defaultPrevented) return;
		if (target.closest('button, a, [role="button"], [data-wikilink], .grip')) return;
		const how = openHow(e);
		if (how) return onOpen?.(row.id, how);
		if (target.closest('.title-input, .title-left')) landing = 'title';
		else landing = target.closest('.block-list') ? await spot(e.clientX, e.clientY) : null;
		rest = cardEl?.getBoundingClientRect() ?? null;
		onActivate();
	}

	async function spot(x: number, y: number): Promise<{ anchor: number; head: number } | null> {
		const range = docEditor?.selected();
		if (range && range.anchor !== range.head) return range;
		const native = getSelection();
		const under = document.caretRangeFromPoint(x, y);
		if (!native || !under) return null;
		native.collapse(under.startContainer, under.startOffset);
		native.modify('extend', 'forward', 'character');
		await new Promise(requestAnimationFrame);
		const at = docEditor?.selected()?.anchor;
		return at === undefined ? null : { anchor: at, head: at };
	}

	const menuOpen = () => !!document.querySelector('.menu, .pop');

	function onCardKey(e: KeyboardEvent) {
		if (!active && !lifted) {
			if (!isNote) return;
			return itemKey(
				e,
				(how) => {
					if (how) return onOpen?.(row.id, how);
					landing = null;
					rest = cardEl?.getBoundingClientRect() ?? null;
					onActivate();
				},
				done !== null && onToggle
			);
		}
		if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && active && !e.defaultPrevented) {
			e.preventDefault();
			e.stopPropagation();
			void openFull(true);
			return;
		}
		if (e.key !== 'Escape' || !active || e.defaultPrevented || e.isComposing || menuOpen()) return;
		const dialog = (e.target as Element).closest('[aria-modal="true"]');
		if (dialog && dialog !== cardEl) return;
		e.preventDefault();
		e.stopPropagation();
		close();
	}

	function onScrim(e: PointerEvent) {
		if (e.button !== 0 || menuOpen()) return;
		e.preventDefault();
		close();
	}

	async function openFull(how?: boolean | 'side') {
		if (active) close();
		await flushAll();
		onOpen?.(row.id, how);
	}

	async function openHistory() {
		const note = tab?.handle;
		close();
		await flushAll();
		if (note) editor.openDoc(note, { history_open: true });
	}

	function onDeleted() {
		close();
		onChanged?.();
	}

	$effect(() => {
		if (!mounted || tab || failed) return;
		let cancelled = false;
		(warm ?? Doc.load(row.id))
			.then((h) => {
				if (!cancelled) tab = new TabState(TabState.docContent(h), {});
			})
			.catch(() => {
				if (!cancelled) failed = true;
			});
		return () => {
			cancelled = true;
		};
	});

	$effect(() => {
		void innerH;
		const hide = !active;
		const list = bodyEl?.querySelector('.doc-editor > .editor > .block-list');
		if (!list) return;
		let trailing = hide && !list.lastElementChild?.matches('.vr-spacer');
		for (const host of [...list.querySelectorAll<HTMLElement>(':scope > .block-host')].reverse()) {
			trailing &&=
				host.dataset.blockKind === 'paragraph' &&
				!host.querySelector('img, video, iframe, canvas') &&
				(host.textContent ?? '').replace(/[\s\u200b]/g, '') === '';
			host.toggleAttribute('data-feed-trail', trailing);
		}
	});

	const isNote = $derived((tab as TabState | null)?.content.type === 'markdown');

	const words = $derived.by(() => {
		const found = new Set<string>();
		const marked = new RegExp(
			`${SNIPPET_MARK_START}([^${SNIPPET_MARK_END}]+)${SNIPPET_MARK_END}`,
			'g'
		);
		for (const m of (hit?.snippet ?? '').matchAll(marked)) {
			for (const word of m[1].toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (word) found.add(word);
		}
		return [...found];
	});

	let footEl: HTMLElement | null = $state(null);
	let actionsEl: HTMLElement | null = $state(null);
	const todayHost = $derived(
		actionsEl ? { el: actionsEl, onChange: () => !up && onChanged?.() } : null
	);
	let blank = $state(false);
	const untitled = $derived(
		done === null && !blank && !up && !hit?.match_indices?.length && isStampTitle(row.title)
	);
	$effect(() => {
		void innerH;
		void active;
		const list = bodyEl?.querySelector('.doc-editor > .editor > .block-list');
		blank = !!list && !hasText(list);
		if (!thin && !list && !failed && (!tab || isNote)) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const frame = requestAnimationFrame(() => {
			onSettled?.();
			const images = [...(bodyEl?.querySelectorAll('img') ?? [])];
			if (known === undefined || images.every((img) => img.complete)) laid = true;
			else timer = setTimeout(() => (laid = true), IMAGE_WAIT);
		});
		return () => {
			cancelAnimationFrame(frame);
			clearTimeout(timer);
		};
	});

	$effect(() => {
		void innerH;
		if (laid && !thin && !lifted && !ghost && cardEl)
			heights.set(row.id, cardEl.getBoundingClientRect().height / zoom);
	});

	$effect(() => {
		void innerH;
		const list = bodyEl?.querySelector('.doc-editor > .editor > .block-list');
		if (!list || !words.length || !('highlights' in CSS)) return;
		const marks = CSS.highlights.get('feed-search') ?? new Highlight();
		CSS.highlights.set('feed-search', marks);
		const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
		const finder = new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped})(?![\\p{L}\\p{N}])`, 'giu');
		const ranges: Range[] = [];
		const walker = document.createTreeWalker(list, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			for (const m of (node.nodeValue ?? '').matchAll(finder)) {
				const range = document.createRange();
				range.setStart(node, m.index);
				range.setEnd(node, m.index + m[0].length);
				ranges.push(range);
				marks.add(range);
			}
		}
		return () => {
			for (const range of ranges) marks.delete(range);
		};
	});
</script>

{#snippet tickBox()}
	<button
		class="check"
		type="button"
		role="checkbox"
		aria-checked={done}
		aria-label={done ? 'Mark not done' : 'Mark done'}
		disabled={!onToggle}
		onclick={onToggle}
	>
		<span class="box"><Check size={11} strokeWidth={3} /></span>
	</button>
{/snippet}

<article
	class="slot"
	class:held={lifted}
	class:ghost={!!ghost}
	data-id={ghost ? undefined : row.id}
	style:height={lifted && !ghost ? `${held}px` : null}
	bind:this={el}
>
	{#if lifted && !ghost}<pre
			class="cat"
			class:leaving={!active}
			aria-hidden="true">{catAwake}</pre>{/if}
	<div class="layer" class:lifted class:carrying bind:this={layerEl}>
		{#if gap}
			<pre
				class="cat"
				aria-hidden="true"
				style:inset="auto"
				style:left="{gap.left}px"
				style:top="{gap.top}px"
				style:width="{gap.width}px"
				style:height="{gap.height}px">{catAwake}</pre>
		{/if}
		{#if lifted}
			<div class="scrim" class:leaving={!active} role="presentation" onpointerdown={onScrim}></div>
		{/if}
		<div
			class="feed-card {tint}"
			class:lifted
			class:up
			class:tinted={!!tint}
			class:slim
			class:thin
			class:pending={!thin && (!mounted || (!tab && !failed))}
			class:holding={floor !== null && !laid && !lifted && !slim}
			class:active
			class:untitled
			class:checked={done !== null}
			class:done={done === true}
			bind:this={cardEl}
			role={lifted ? 'dialog' : 'article'}
			tabindex="-1"
			aria-modal={lifted ? 'true' : undefined}
			aria-label={row.title}
			style:top={lifted ? `${frame.top}px` : null}
			style:left={lifted ? `${frame.left}px` : null}
			style:width={lifted ? `${frame.width}px` : null}
			style:max-height={up ? `${frame.max}px` : null}
			style:min-height={floor !== null && !laid && !lifted && !slim ? `${floor}px` : null}
			onclick={onCardClick}
			oncontextmenu={(e) => !active && onMenu?.(e)}
			onkeydown={onCardKey}
			onkeyup={() => (formatBar = true)}
			onpointerup={() => (formatBar = true)}
		>
			{#if thin}
				<div
					class="line"
					role="presentation"
					draggable={moveable}
					ondragstart={(e) => startMove(e, { kind: 'doc', id: row.id }, row.title)}
					ondragend={endMove}
				>
					{@render tickBox()}
					<span class="line-title">
						{@html highlightTitle(row.title || 'untitled', hit?.match_indices ?? [])}
					</span>
					{#if onToday}<TodayMark />{/if}
					{#if sharing}<SharedMark {sharing} />{/if}
					<span class="line-values">{@render values?.()}</span>
					<div class="actions">
						<button
							type="button"
							tabindex="-1"
							title="Open full page"
							aria-label="Open full page"
							onclick={() => openFull(true)}
						>
							<Maximize2 size={13} strokeWidth={1.75} />
						</button>
						<button
							type="button"
							tabindex="-1"
							title="Open to the side"
							aria-label="Open to the side"
							onclick={() => openFull('side')}
						>
							<PanelRight size={14} strokeWidth={1.75} />
						</button>
					</div>
				</div>
			{:else if mounted && tab && isNote}
				{#if done !== null}
					{@render tickBox()}
				{/if}
				<div
					class="body"
					bind:this={bodyEl}
					class:clamped={tall && !up}
					class:blank={blank && !active}
					style:max-height={up ? null : `${tall ? CLAMP : CLAMP + 60}px`}
				>
					<div bind:clientHeight={innerH}>
						<DocumentEditor
							bind:this={docEditor}
							{tab}
							{editor}
							{settings}
							flow
							barHeader
							metaHost={footEl}
							{todayHost}
							titleMarks={active ? undefined : hit?.match_indices}
							findBar={false}
							{formatBar}
							readOnly={!active}
							showOpenFolder={false}
							onHistory={openHistory}
							{onDeleted}
							onRestored={() => onChanged?.()}
						/>
					</div>
				</div>
				<div class="foot">
					<div class="rest">
						<span class="rest-where">
							{#if place}
								<span>
									{#if place.emoji}<span class="rest-emoji">
											{place.emoji}
										</span>{/if}{place.label}{#if place.synced && !sharing}
										<span class="cloud" title={`Synced in ${place.synced}`}>
											<Cloud size={12} />
										</span>
									{/if}
								</span>
							{/if}
							{#each tags as t (t)}
								<span>
									{#if `tag:${t}` === TODO}<span class="rest-todo">
											<CircleCheckBig size={13} strokeWidth={1.75} />
										</span>{:else}#{/if}
									{t}
								</span>
							{/each}
						</span>
						{#if onToday}<TodayMark />{/if}
						{#if sharing}<SharedMark {sharing} />{/if}
						<span>{formatDateCompact(date)}</span>
					</div>
					<div class="foot-meta" bind:this={footEl}></div>
					<div class="actions" bind:this={actionsEl}>
						<button
							type="button"
							title="Open full page (Ctrl+Enter)"
							aria-label="Open full page"
							onclick={() => openFull(true)}
						>
							<Maximize2 size={13} strokeWidth={1.75} />
						</button>
						<button
							type="button"
							title="Open to the side"
							aria-label="Open to the side"
							onclick={() => openFull('side')}
						>
							<PanelRight size={14} strokeWidth={1.75} />
						</button>
						{#if moveable}
							<span
								class="grip"
								role="presentation"
								title="Drag into a folder"
								draggable="true"
								ondragstart={(e) => {
									startMove(e, { kind: 'doc', id: row.id }, untitled ? 'Note' : row.title);
									requestAnimationFrame(() => (carrying = true));
								}}
								ondragend={() => {
									carrying = false;
									endMove();
								}}
							>
								<GripVertical size={14} strokeWidth={1.75} />
							</span>
						{/if}
					</div>
				</div>
			{:else if mounted && (tab || failed)}
				<button class="plain" type="button" onclick={(e) => onOpen?.(row.id, openHow(e))}>
					<span class="plain-title">{row.title}</span>
					<ArrowUpRight size={14} strokeWidth={1.75} />
				</button>
			{/if}
			{#if up}<ScrollThumb scroller={bodyEl} top={24} />{/if}
		</div>
	</div>
</article>

<style>
	.slot {
		position: relative;
		flex-shrink: 0;
		width: 100%;
		max-width: var(--row-width);
		margin: 0 auto;
	}

	.slot.ghost {
		position: absolute;
		inset: 0 0 auto;
		height: 0;
		/* Clipped by paint containment, not overflow: aragonite caches its editor's clipping
		   ancestors on first read, and an overflow-clipping slot of no height left the lifted
		   dialog a band of no height, so every keystroke scrolled the caret's line to the top. */
		contain: paint;
		visibility: hidden;
	}

	.cat {
		position: absolute;
		inset: 0;
		display: grid;
		place-content: center;
		margin: 0;
		overflow: hidden;
		font-family: var(--font-mono);
		font-size: 11px;
		line-height: 1.15;
		color: var(--color-ui-muted);
		user-select: none;
		animation: dim 160ms ease;
	}

	.cat.leaving {
		opacity: 0;
		transition: opacity 100ms ease;
	}

	.layer.lifted {
		position: absolute;
		inset: 0;
		z-index: 20;
	}

	.layer {
		transition: opacity 110ms ease;
	}

	.layer.lifted.carrying {
		opacity: 0.15;
		pointer-events: none;
	}

	.scrim {
		position: absolute;
		inset: 0;
		background: var(--scrim);
		-webkit-backdrop-filter: var(--scrim-blur);
		backdrop-filter: var(--scrim-blur);
		animation: dim 160ms ease;
	}

	.scrim.leaving {
		opacity: 0;
		pointer-events: none;
		transition: opacity 150ms ease;
	}

	@keyframes dim {
		from {
			opacity: 0;
		}
	}

	.feed-card {
		position: relative;
		box-sizing: border-box;
		width: 100%;
		border-radius: 8px;
		background: transparent;
		box-shadow: inset 0 0 0 1px var(--color-border);
		transition: background 110ms ease;
	}

	.feed-card:not(.lifted) {
		zoom: var(--view-zoom, 1);
	}

	.feed-card:not(.tinted, .lifted):hover {
		background: var(--chip-bg);
	}

	.feed-card.pending {
		min-height: 180px;
	}

	.feed-card.holding {
		display: flex;
		flex-direction: column;
	}

	.feed-card.holding .foot {
		flex-shrink: 0;
		margin-top: auto;
	}

	.feed-card.tinted {
		background: hsl(var(--tag-h, 0) var(--tag-s, 0%) var(--tag-bg-l, 90%) / var(--area-alpha, 0.4));
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
	}

	.foot {
		position: relative;
		display: flex;
		align-items: center;
		gap: 8px;
		box-sizing: border-box;
		height: 33px;
		margin-top: 3px;
		padding: 0 10px 9px 16px;
	}

	.rest {
		position: absolute;
		inset: 0 16px 9px;
		display: flex;
		align-items: center;
		gap: 8px;
		font-family: var(--font-ui);
		font-size: 12px;
		color: var(--color-ui-muted);
		pointer-events: none;
		transition: opacity 110ms ease;
	}

	.rest-where {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.rest-where > span + span {
		margin-left: 8px;
	}

	.rest-emoji {
		margin-right: 5px;
		font-size: 11px;
	}

	.cloud {
		margin-left: 5px;
	}

	.cloud :global(svg) {
		vertical-align: -2px;
	}

	.rest-todo :global(svg) {
		vertical-align: -2px;
	}

	.line {
		position: relative;
		display: flex;
		align-items: center;
		gap: 10px;
		box-sizing: border-box;
		height: 46px;
		padding: 0 16px;
		cursor: pointer;
	}

	.line .check {
		position: static;
	}

	.line-title {
		flex: 0 1 auto;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		font-family: var(--font-ui);
		font-size: 15px;
		line-height: 20px;
		letter-spacing: -0.005em;
		color: var(--color-text-secondary);
	}

	.line-title :global(mark) {
		background: var(--search-mark-bg, rgba(255, 200, 0, 0.35));
		color: inherit;
		border-radius: 2px;
	}

	.done .line-title {
		color: var(--color-ui-muted);
		text-decoration: line-through;
		text-decoration-color: var(--color-border);
	}

	.line-values {
		flex: 0 0 auto;
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 12px;
		max-width: 50%;
		margin-left: auto;
		overflow: hidden;
		white-space: nowrap;
		font-family: var(--font-ui);
		font-size: 12px;
		color: var(--color-ui-muted);
		transition: opacity 110ms ease;
	}

	.line-values :global(.value.value.chip),
	.line-values :global(.value .pill),
	.line-values :global(.value .tag) {
		height: auto;
		padding: 0;
		background: transparent;
		font-size: inherit;
	}

	.line-values :global(.value:not(.overdue, .due-today)),
	.line-values :global(.value:not(.overdue, .due-today) *) {
		color: inherit;
	}

	.line-values :global(.value.chip .prefix) {
		display: none;
	}

	.feed-card:is(:hover, :focus-within) .line-values {
		opacity: 0;
	}

	.line .actions {
		position: absolute;
		right: 10px;
	}

	.slim:not(.up, .thin) .body {
		padding-top: 13px;
	}

	.slim:not(.up, .thin) .check {
		top: 15px;
	}

	.foot-meta,
	.actions {
		opacity: 0;
		transition: opacity 110ms ease;
	}

	.feed-card:hover .rest,
	.feed-card:focus-within .rest,
	.feed-card.active .rest,
	.feed-card:has(:global(.foot-meta .open)) .rest {
		opacity: 0;
	}

	.body :global(.head-row .top-actions),
	.body :global(.head-row .kebab) {
		opacity: 0;
		transition: opacity 110ms ease;
	}

	.feed-card:hover :is(.foot-meta, .actions),
	.feed-card:focus-within :is(.foot-meta, .actions),
	.feed-card.active :is(.foot-meta, .actions),
	.feed-card:has(:global(.foot-meta .open)) :is(.foot-meta, .actions),
	.feed-card:hover .body :global(.head-row .top-actions),
	.feed-card:focus-within .body :global(.head-row .top-actions),
	.feed-card.active .body :global(.head-row .top-actions),
	.feed-card:hover .body :global(.head-row .kebab),
	.feed-card:focus-within .body :global(.head-row .kebab),
	.feed-card.active .body :global(.head-row .kebab) {
		opacity: 1;
	}

	.grip {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		margin-right: -5px;
		color: var(--color-ui-muted);
		cursor: grab;
	}

	.foot-meta {
		display: flex;
		flex: 1;
		min-width: 0;
		margin-left: -8px;
		overflow-x: auto;
		scrollbar-width: none;
	}

	.checked .foot-meta :global(.todo .check) {
		display: none;
	}

	.foot-meta :global(.meta-row) {
		flex-wrap: nowrap;
		margin: 0;
	}

	.foot-meta :global(.meta-row *) {
		flex-shrink: 0;
		flex-wrap: nowrap;
	}

	.body {
		--vr-spacer-bg: transparent;
		padding: 15px 0 0;
		overflow: auto hidden;
		scrollbar-width: none;
		opacity: 0;
	}

	.body:has(:global(.editor)) {
		opacity: 1;
		transition: opacity 90ms ease;
	}

	.body :global(.doc-editor.flow > .editor > .editor-tail) {
		margin-bottom: 0;
	}

	.body :global(.doc-editor.flow > .editor:not(:has(> .editor-tail)) > .block-list) {
		padding-bottom: 0;
	}

	.body.blank :global(.doc-editor.flow > .editor > .block-list) {
		display: none;
	}

	.body :global(.block-host[data-feed-trail]) {
		display: none;
	}

	.body :global(.block-list::highlight(feed-search)) {
		background: var(--search-mark-bg, rgba(255, 200, 0, 0.35));
	}

	.body :global(.doc-editor) {
		--editor-font-size: 13px !important;
		--font-editor: var(--font-ui) !important;
	}

	.body :global(.doc-editor.flow > .editor) {
		line-height: 1.55;
		color: var(--color-text-secondary);
	}

	.body :global(.doc-editor.flow > .editor > .block-list) {
		padding-inline: 16px;
	}

	.body :global(.doc-editor.flow .hero-inner) {
		margin-top: 0;
		padding: 0 16px 2px;
	}

	.body.blank :global(.doc-editor.flow .hero-inner) {
		padding-bottom: 4px;
	}

	.body :global(.doc-editor.flow .head-row) {
		margin-block: -1px;
	}

	.body :global(.doc-editor.flow .title-ghost),
	.body :global(.doc-editor.flow .title-input) {
		font-size: 15px;
		line-height: 20px;
		letter-spacing: -0.005em;
	}

	.body :global(.doc-editor.flow .title-input) {
		color: var(--color-text-secondary);
	}

	.body :global(.doc-editor.flow .title-ghost:not(.marked)) {
		visibility: visible;
		color: transparent;
	}

	.feed-card:not(.done) .line-title::first-letter,
	.feed-card:not(.done) .body :global(.title-ghost)::first-letter {
		text-decoration: underline;
		text-decoration-color: var(--color-text-secondary);
		text-decoration-thickness: 1px;
		text-underline-offset: 3px;
	}

	.checked .body :global(.title-left) {
		padding-left: 26px;
	}

	.done .body :global(.doc-editor.flow .title-input) {
		color: var(--color-ui-muted);
		text-decoration: line-through;
		text-decoration-color: var(--color-border);
	}

	.untitled .body {
		padding-top: 11px;
	}

	.untitled .body :global(.doc-hero) {
		position: absolute;
		top: 11px;
		right: 0;
		z-index: 1;
	}

	.untitled .body :global(.title-left),
	.untitled .body :global(.top-actions) {
		display: none;
	}

	.check {
		position: absolute;
		top: 17px;
		left: 16px;
		z-index: 2;
		display: inline-flex;
		padding: 0;
		border: 0;
		background: transparent;
		cursor: pointer;
	}

	.box {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		box-sizing: border-box;
		width: 16px;
		height: 16px;
		border: 1.5px solid var(--color-ui-muted);
		border-radius: 4px;
		color: transparent;
	}

	.check:enabled:hover .box {
		border-color: var(--color-text-secondary);
	}

	.done .check .box {
		border-color: var(--color-accent);
		background: var(--color-accent);
		color: #fff;
	}

	.body.clamped {
		-webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 72px), transparent);
		mask-image: linear-gradient(to bottom, #000 calc(100% - 72px), transparent);
	}

	.actions {
		display: flex;
		flex-shrink: 0;
		gap: 2px;
		margin-left: auto;
	}

	.actions :global(button) {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 26px;
		height: 26px;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.actions :global(button:hover) {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.actions :global(.today-btn.on circle) {
		fill: currentColor;
	}

	.plain {
		display: flex;
		align-items: center;
		gap: 8px;
		box-sizing: border-box;
		width: 100%;
		padding: 15px 16px;
		border: none;
		background: transparent;
		font-family: var(--font-ui);
		font-size: 15px;
		line-height: 20px;
		text-align: left;
		color: var(--color-text-secondary);
		cursor: pointer;
	}

	.plain :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.plain-title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.feed-card.lifted {
		position: absolute;
		isolation: isolate;
		background: var(--color-surface);
	}

	.feed-card.up {
		display: flex;
		flex-direction: column;
		border-radius: 20px;
		box-shadow: none;
	}

	.feed-card.lifted::before,
	.feed-card.lifted::after {
		content: '';
		position: absolute;
		inset: 0;
		z-index: -1;
		border-radius: inherit;
		opacity: 0;
		pointer-events: none;
		transition: opacity 150ms ease;
	}

	.feed-card.lifted:not(.tinted)::before {
		background: var(--chip-bg-hover);
	}

	.feed-card.lifted::after {
		box-shadow: var(--menu-shadow);
	}

	.feed-card.up::before,
	.feed-card.up::after {
		opacity: 1;
		animation: dim 150ms ease;
	}

	.feed-card.up .body {
		padding-top: 24px;
		flex: 0 1 auto;
		min-height: 110px;
		overflow-y: auto;
		cursor: text;
	}

	.feed-card.lifted.tinted {
		background: linear-gradient(
				hsl(var(--tag-h, 0) var(--tag-s, 0%) var(--tag-bg-l, 90%) / var(--area-alpha, 0.4)),
				hsl(var(--tag-h, 0) var(--tag-s, 0%) var(--tag-bg-l, 90%) / var(--area-alpha, 0.4))
			)
			var(--color-surface);
	}

	.feed-card.up .foot {
		flex-shrink: 0;
		align-items: flex-end;
		height: auto;
		min-height: 52px;
		padding: 0 24px 22px 30px;
	}

	.up .actions {
		margin-bottom: -1px;
	}

	.up .foot-meta :global(:is(.meta-row, .tags-chip)) {
		flex-wrap: wrap;
	}

	.up .body :global(.doc-editor) {
		--editor-font-size: 15px !important;
	}

	.up .body :global(.doc-editor.flow > .editor) {
		color: var(--color-text-primary);
	}

	.up .body :global(.doc-editor.flow > .editor > .block-list) {
		padding-inline: 30px;
	}

	.up .body :global(.doc-editor.flow > .editor > .editor-tail) {
		height: 12px;
		margin-top: 0;
	}

	.up .body :global(.doc-editor.flow .hero-inner) {
		padding-inline: 30px 24px;
	}

	.up .body :global(.doc-editor.flow .title-ghost),
	.up .body :global(.doc-editor.flow .title-input) {
		font-size: 18px;
		line-height: 25px;
	}

	.feed-card.up .check {
		top: 29px;
		left: 30px;
	}

	.feed-card:not(.lifted):focus-visible {
		box-shadow: inset 0 0 0 1.5px var(--focus-ring);
	}

	.feed-card:not(.lifted, .tinted):focus-visible {
		background: var(--chip-bg);
	}
</style>
