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
	import type { MemberRow } from '#lib/models/View.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import Doc, { type AnyDoc } from '#lib/models/Doc.js';
	import DocumentEditor from '../editor/DocumentEditor.svelte';
	import { ArrowUpRight, PanelRight, SquareArrowOutUpRight, TextCursor } from '@lucide/svelte';
	import { tick, untrack } from 'svelte';
	import type { SearchResult } from '#lib/services/search.js';
	import { SNIPPET_MARK_START, SNIPPET_MARK_END } from '#lib/util/dom.js';

	let {
		row,
		hit,
		tint = '',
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
		const marked = new RegExp(`${SNIPPET_MARK_START}([^${SNIPPET_MARK_END}]+)${SNIPPET_MARK_END}`, 'g');
		for (const m of (hit?.snippet ?? '').matchAll(marked)) {
			for (const word of m[1].toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (word) found.add(word);
		}
		return [...found];
	});

	let footEl: HTMLElement | null = $state(null);
	let blank = $state(false);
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
	bind:this={el}
	onpointerdowncapture={(e) => {
		if (active || !isNote || (e.target as HTMLElement).closest('.toggle, .actions')) return;
		void setExpanded(true);
		onActivate();
	}}
>
	{#if mounted && tab && isNote}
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
			<div class="foot-meta" bind:this={footEl}></div>
			<div class="actions">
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
		max-width: var(--page-max-width, 1200px);
		margin: 0 auto;
		min-height: 72px;
		border-radius: 8px;
		background: transparent;
		box-shadow: inset 0 0 0 1px var(--color-border);
		transition: background 110ms ease;
	}

	.feed-card:not(.tinted):hover,
	.feed-card:not(.tinted):focus-within,
	.feed-card.active:not(.tinted) {
		background: var(--card-bg);
	}

	:global(:root[data-theme-type='light']) .feed-card:not(.tinted):hover,
	:global(:root[data-theme-type='light']) .feed-card:not(.tinted):focus-within,
	:global(:root[data-theme-type='light']) .feed-card.active:not(.tinted) {
		background: rgba(0, 0, 0, 0.025);
	}

	.feed-card.pending {
		min-height: 180px;
	}

	.feed-card.tinted {
		background: hsl(var(--tag-h, 0) var(--tag-s, 0%) var(--tag-bg-l, 90%) / var(--area-alpha, 0.4));
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
	}

	.foot {
		display: flex;
		align-items: center;
		gap: 8px;
		height: 38px;
		padding: 0 10px 8px 24px;
		opacity: 0;
		transition: opacity 110ms ease;
	}

	.body :global(.head-row .top-actions),
	.body :global(.head-row .kebab) {
		opacity: 0;
		transition: opacity 110ms ease;
	}

	.feed-card:hover .foot,
	.feed-card:focus-within .foot,
	.feed-card.active .foot,
	.feed-card:has(:global(.foot-meta .open)) .foot,
	.feed-card:hover .body :global(.head-row .top-actions),
	.feed-card:focus-within .body :global(.head-row .top-actions),
	.feed-card.active .body :global(.head-row .top-actions),
	.feed-card:hover .body :global(.head-row .kebab),
	.feed-card:focus-within .body :global(.head-row .kebab),
	.feed-card.active .body :global(.head-row .kebab) {
		opacity: 1;
	}

	.foot-meta {
		display: flex;
		flex: 1;
		min-width: 0;
		overflow: hidden;
	}

	.foot-meta :global(.meta-row) {
		flex-wrap: nowrap;
		margin-top: 0;
		overflow: hidden;
	}

	.foot-meta :global(.meta-row *) {
		flex-shrink: 0;
		flex-wrap: nowrap;
	}

	.body {
		padding: 24px 0 0;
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
		padding-bottom: 6px;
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
		max-width: var(--page-max-width, 1200px);
		margin: 0 auto;
		padding: 24px;
		border: none;
		background: transparent;
		font-family: var(--font-ui);
		font-size: 16px;
		font-weight: 600;
		text-align: left;
		color: var(--color-ui-muted);
	}

	.plain {
		color: var(--color-text-primary);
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
