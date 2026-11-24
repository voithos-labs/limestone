<script lang="ts">
	import type { MemberRow } from '#lib/models/View.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import Doc, { type AnyDoc } from '#lib/models/Doc.js';
	import DocumentEditor from '../editor/DocumentEditor.svelte';
	import { ArrowUpRight } from '@lucide/svelte';
	import { tick, untrack } from 'svelte';

	let {
		row,
		editor,
		settings,
		active,
		autofocus = false,
		warm,
		onActivate,
		onOpen
	}: {
		row: MemberRow;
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
				near = true;
				io.disconnect();
			},
			{ rootMargin: '200px 0px' }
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

	const isNote = $derived((tab as TabState | null)?.content.type === 'markdown');
</script>

<article
	class="feed-card"
	bind:this={el}
	onpointerdowncapture={(e) => {
		if (active || !isNote || (e.target as HTMLElement).closest('.toggle')) return;
		void setExpanded(true);
		onActivate();
	}}
>
	{#if mounted && tab && isNote}
		<div
			class="body"
			bind:this={bodyEl}
			class:clamped={tall && !expanded}
			style:max-height={tall && !expanded ? `${CLAMP}px` : null}
		>
			<div bind:clientHeight={innerH}>
				<DocumentEditor
					{tab}
					{editor}
					{settings}
					flow
					barHeader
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
	{:else if mounted && (tab || failed)}
		<button class="plain" type="button" onclick={() => onOpen?.(row.id)}>
			<span class="plain-title">{row.title}</span>
			<ArrowUpRight size={14} strokeWidth={1.75} />
		</button>
	{/if}
</article>

<style>
	.feed-card {
		box-sizing: border-box;
		width: 100%;
		max-width: var(--page-max-width, 1200px);
		margin: 0 auto;
		min-height: 96px;
		border-radius: 12px;
		background: var(--card-bg);
	}

	:global(:root[data-theme-type='light']) .feed-card {
		background: rgba(255, 255, 255, 0.36);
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
		padding-bottom: 36px;
	}

	.body.clamped {
		overflow: hidden;
		-webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 72px), transparent);
		mask-image: linear-gradient(to bottom, #000 calc(100% - 72px), transparent);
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
