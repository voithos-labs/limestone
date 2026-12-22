<script lang="ts" module>
	const waiting: (() => void)[] = [];
	let draining = false;

	function drain() {
		waiting.shift()?.();
		if (waiting.length) requestAnimationFrame(drain);
		else draining = false;
	}

	function queueMount(mount: () => void) {
		waiting.push(mount);
		if (draining) return;
		draining = true;
		requestAnimationFrame(drain);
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
		PanelRight,
		SquareArrowOutUpRight,
		TextCursor
	} from '@lucide/svelte';
	import { tick, untrack } from 'svelte';
	import { startMove, endMove } from '#lib/views/move.svelte.js';
	import type { Place } from '#lib/views/FaceRows.svelte.js';
	import { formatDateCompact, isStampTitle } from '#lib/views/dateFormat.js';
	import type { SearchResult } from '#lib/services/search.js';
	import { SNIPPET_MARK_START, SNIPPET_MARK_END } from '#lib/util/dom.js';

	let {
		row,
		hit,
		tint = '',
		place = null,
		tags = [],
		date,
		done = null,
		onToggle,
		moveable = false,
		editor,
		settings,
		active,
		autofocus = false,
		warm,
		onActivate,
		onOpen
	}: {
		row: MemberRow;
		hit?: SearchResult;
		tint?: string;
		place?: Place | null;
		tags?: string[];
		date: string | number;
		done?: boolean | null;
		onToggle?: () => void;
		moveable?: boolean;
		editor: EditorState;
		settings: SettingsState;
		active: boolean;
		autofocus?: boolean | 'title';
		warm?: Promise<AnyDoc>;
		onActivate: () => void;
		onOpen?: (rowId: string, newTab?: boolean | 'side') => void;
	} = $props();

	let el: HTMLElement | null = $state(null);
	let near = $state(untrack(() => !!warm));
	let innerH = $state(0);
	let expanded = $state(false);
	const CLAMP = 420;
	const tall = $derived(innerH > CLAMP + 80);
	let bodyEl: HTMLElement | null = $state(null);

	async function setExpanded(next: boolean) {
		const node = bodyEl;
		if (next === expanded) return;
		const from = node?.offsetHeight ?? 0;
		expanded = next;
		if (!node || !tall) return;
		await tick();
		const to = node.offsetHeight;
		if (from === to) return;
		node.animate(
			[
				{ maxHeight: `${from}px`, overflow: 'hidden' },
				{ maxHeight: `${to}px`, overflow: 'hidden' }
			],
			{ duration: 50, easing: 'ease-out' }
		);
	}
	let tab: TabState | null = $state(null);
	let failed = $state(false);

	$effect(() => {
		const node = el;
		if (!node) return;
		const io = new IntersectionObserver(
			([entry]) => {
				if (!entry.isIntersecting) return;
				queueMount(() => (near = true));
				io.disconnect();
			},
			{ root: scrollerOf(node), rootMargin: '1200px 0px' }
		);
		io.observe(node);
		return () => io.disconnect();
	});

	const mounted = $derived(near || active);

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
		let trailing = hide;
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
	let blank = $state(false);
	const untitled = $derived(
		done === null && !blank && !autofocus && !hit?.match_indices?.length && isStampTitle(row.title)
	);
	$effect(() => {
		void innerH;
		void active;
		const list = bodyEl?.querySelector('.doc-editor > .editor > .block-list');
		blank =
			!!list &&
			!(list.textContent ?? '').replace(/\u200b/g, '').trim() &&
			!list.querySelector('img, video, audio, canvas, table, hr, input, iframe, pre');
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

<article
	class="feed-card {tint}"
	class:tinted={!!tint}
	class:pending={!mounted || (!tab && !failed)}
	class:active
	class:untitled
	class:checked={done !== null}
	class:done={done === true}
	bind:this={el}
	onpointerdowncapture={(e) => {
		if (active || !isNote || (e.target as HTMLElement).closest('.toggle, .actions, .check')) return;
		void setExpanded(true);
		onActivate();
	}}
>
	{#if mounted && tab && isNote}
		{#if done !== null}
			<button
				class="check"
				type="button"
				role="checkbox"
				aria-checked={done}
				aria-label={done ? 'Mark not done' : 'Mark done'}
				onclick={onToggle}
			>
				<span class="box"><Check size={11} strokeWidth={3} /></span>
			</button>
		{/if}
		<div
			class="body"
			bind:this={bodyEl}
			class:clamped={tall && !expanded}
			class:blank={blank && !active}
			style:max-height={tall && !expanded ? `${CLAMP}px` : null}
		>
			<div bind:clientHeight={innerH}>
				<DocumentEditor
					{tab}
					{editor}
					{settings}
					flow
					barHeader
					metaHost={footEl}
					titleMarks={active ? undefined : hit?.match_indices}
					findBar={false}
					{autofocus}
					readOnly={!active}
					showOpenFolder={false}
				/>
			</div>
		</div>
		{#if tall}
			<button class="toggle" type="button" onclick={() => setExpanded(!expanded)}>
				{expanded ? 'Collapse' : 'Expand'}
			</button>
		{/if}
		<div class="foot">
			<div class="rest">
				<span class="rest-where">
					{#if place}
						<span>
							{#if place.emoji}<span class="rest-emoji">
									{place.emoji}
								</span>{/if}{place.label}{#if place.synced}
								<span class="cloud" title={`Synced in ${place.synced}`}><Cloud size={12} /></span>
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
				<span>{formatDateCompact(date)}</span>
			</div>
			<div class="foot-meta" bind:this={footEl}></div>
			<div class="actions">
				{#if moveable}
					<span
						class="grip"
						role="presentation"
						title="Drag into a folder"
						draggable="true"
						ondragstart={(e) =>
							startMove(e, { kind: 'doc', id: row.id }, untitled ? 'Note' : row.title)}
						ondragend={endMove}
					>
						<GripVertical size={14} strokeWidth={1.75} />
					</span>
				{/if}
				<button
					type="button"
					title="Open to the side"
					aria-label="Open to the side"
					onclick={() => onOpen?.(row.id, 'side')}
				>
					<PanelRight size={14} strokeWidth={1.75} />
				</button>
				<button
					type="button"
					title="Open in new tab"
					aria-label="Open in new tab"
					onclick={() => onOpen?.(row.id, true)}
				>
					<SquareArrowOutUpRight size={14} strokeWidth={1.75} />
				</button>
				<button
					type="button"
					title="Open here"
					aria-label="Open here"
					onclick={() => onOpen?.(row.id)}
				>
					<TextCursor size={14} strokeWidth={1.75} />
				</button>
			</div>
		</div>
	{:else if mounted && (tab || failed)}
		<button class="plain" type="button" onclick={() => onOpen?.(row.id)}>
			<span class="plain-title">{row.title}</span>
			<ArrowUpRight size={14} strokeWidth={1.75} />
		</button>
	{/if}
</article>

<style>
	.feed-card {
		position: relative;
		box-sizing: border-box;
		width: 100%;
		max-width: var(--feed-width);
		margin: 0 auto;
		border-radius: 8px;
		background: transparent;
		box-shadow: inset 0 0 0 1px var(--color-border);
		transition: background 110ms ease;
	}

	.feed-card:not(.tinted):hover,
	.feed-card:not(.tinted):focus-within,
	.feed-card.active:not(.tinted) {
		background: var(--chip-bg);
	}

	.feed-card.pending {
		min-height: 180px;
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
		color: var(--color-ui-muted);
		cursor: grab;
	}

	.foot-meta {
		display: flex;
		flex: 1;
		min-width: 0;
		overflow-x: auto;
		scrollbar-width: none;
	}

	.foot-meta :global(.meta-row) {
		flex-wrap: nowrap;
		margin-top: 0;
	}

	.foot-meta :global(.meta-row *) {
		flex-shrink: 0;
		flex-wrap: nowrap;
	}

	.body {
		padding: 15px 0 0;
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

	.check:hover .box {
		border-color: var(--color-text-secondary);
	}

	.done .check .box {
		border-color: var(--color-accent);
		background: var(--color-accent);
		color: #fff;
	}

	.body.clamped {
		overflow: hidden;
		-webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 72px), transparent);
		mask-image: linear-gradient(to bottom, #000 calc(100% - 72px), transparent);
	}

	.actions {
		display: flex;
		flex-shrink: 0;
		gap: 2px;
		margin-left: auto;
	}

	.actions button {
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

	.actions button:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.toggle {
		display: block;
		margin: 0 auto 10px;
		padding: 4px 10px;
		border: none;
		border-radius: 6px;
		background: transparent;
		font-family: var(--font-ui);
		font-size: 12px;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.toggle:hover {
		background: var(--chip-bg);
		color: var(--color-text-primary);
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
</style>
