<script lang="ts">
	import type { MemberRow } from '#lib/models/View.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import Doc, { type AnyDoc } from '#lib/models/Doc.js';
	import DocumentEditor from '../editor/DocumentEditor.svelte';
	import { ArrowUpRight, PanelRight, SquareArrowOutUpRight, TextCursor } from '@lucide/svelte';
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
	const CLAMP = 840;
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
</script>

<article
	class="feed-card"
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
			<button type="button" title="Open" aria-label="Open" onclick={() => onOpen?.(row.id)}>
				<TextCursor size={14} strokeWidth={1.75} />
			</button>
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
		min-height: 96px;
		border-radius: 12px;
		background: var(--card-bg);
		box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--color-text-primary) 7%, transparent);
	}

	:global(:root[data-theme-type='light']) .feed-card {
		background: color-mix(in srgb, var(--color-text-primary) 2.5%, transparent);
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

	.body :global(.block-host[data-feed-trail]) {
		display: none;
	}

	.body.clamped {
		overflow: hidden;
		-webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 72px), transparent);
		mask-image: linear-gradient(to bottom, #000 calc(100% - 72px), transparent);
	}

	.actions {
		position: absolute;
		right: 10px;
		bottom: 10px;
		display: flex;
		gap: 2px;
		opacity: 0;
		transition: opacity 90ms ease;
	}

	.feed-card:hover .actions,
	.feed-card:focus-within .actions {
		opacity: 1;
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
