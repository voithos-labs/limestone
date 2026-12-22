<script lang="ts">
	import { tabSwitcher } from '#lib/overlays.svelte.js';
	import type { FocusTarget } from '#lib/models/EditorState.svelte.js';
	import { getViewIcon } from '#lib/views/filterDisplay.js';
	import PdfIcon from '../ui/PdfIcon.svelte';
	import {
		CircleUser,
		FolderInput,
		LayoutGridCircles,
		LayoutPanelTop,
		Plus,
		Scale,
		Settings,
		TextAlignStart,
		Users
	} from '@lucide/svelte';

	const PAGES = {
		settings: { label: 'Settings', icon: Settings },
		account: { label: 'Account', icon: CircleUser },
		sources: { label: 'Sources', icon: FolderInput }
	};
	const ICONS = {
		markdown: TextAlignStart,
		pdf: PdfIcon,
		home: LayoutGridCircles,
		shared: Users,
		projects: LayoutPanelTop,
		new: Plus,
		licenses: Scale
	};

	function describe(target: FocusTarget) {
		if (target.kind === 'search') return null;
		if (target.kind !== 'tab') return { ...PAGES[target.kind], emoji: '' };
		const tab = tabSwitcher.editor?.tabs.find((t) => t.id === target.id);
		if (!tab) return null;
		const { origin } = tab;
		if (origin.type === 'view')
			return { label: tab.title, icon: getViewIcon(origin.view), emoji: origin.view.emoji };
		return { label: tab.title, icon: ICONS[origin.type], emoji: '' };
	}

	function onKeyup(e: KeyboardEvent) {
		if (tabSwitcher.editor && !e.ctrlKey && !e.metaKey && !e.altKey) tabSwitcher.commit();
	}

	function onKeydown(e: KeyboardEvent) {
		if (!tabSwitcher.editor || e.key !== 'Escape') return;
		e.preventDefault();
		e.stopPropagation();
		tabSwitcher.cancel();
	}

	function reveal(node: HTMLElement, active: boolean) {
		const update = (on: boolean) => on && node.scrollIntoView({ block: 'nearest' });
		update(active);
		return { update };
	}
</script>

<svelte:window
	onkeyupcapture={onKeyup}
	onkeydowncapture={onKeydown}
	onblur={() => tabSwitcher.cancel()}
/>

{#if tabSwitcher.visible}
	<div class="overlay" role="presentation" onpointerdown={() => tabSwitcher.cancel()}>
		<div class="switcher" role="listbox" aria-label="Recent tabs" tabindex="-1">
			{#each tabSwitcher.targets as target, i (target.kind === 'tab' ? target.id : target.kind)}
				{@const item = describe(target)}
				{#if item}
					{@const Icon = item.icon}
					<div
						class="row"
						class:active={i === tabSwitcher.index}
						role="option"
						tabindex="-1"
						aria-selected={i === tabSwitcher.index}
						use:reveal={i === tabSwitcher.index}
						onpointerdown={(e) => {
							e.preventDefault();
							e.stopPropagation();
							tabSwitcher.commit(i);
						}}
					>
						<span class="icon">
							{#if item.emoji}{item.emoji}{:else}<Icon size={15} strokeWidth={1.75} />{/if}
						</span>
						<span class="label">{item.label}</span>
					</div>
				{/if}
			{/each}
		</div>
	</div>
{/if}

<style>
	.overlay {
		position: fixed;
		inset: 0;
		z-index: 1400;
		display: flex;
		align-items: flex-start;
		justify-content: center;
		padding-top: 15vh;
	}

	.switcher {
		width: 340px;
		max-width: calc(100vw - 32px);
		max-height: min(420px, 70vh);
		padding: 6px;
		border: 1px solid var(--color-border);
		border-radius: 12px;
		background: var(--color-bg);
		box-shadow: var(--dialog-shadow);
		font-family: var(--font-ui);
		font-size: 13.5px;
		color: var(--color-text-primary);
		overflow-y: auto;
		scrollbar-width: none;
	}

	.switcher::-webkit-scrollbar {
		display: none;
	}

	.row {
		display: flex;
		align-items: center;
		gap: 10px;
		height: 36px;
		padding: 0 10px;
		border-radius: 7px;
		cursor: pointer;
	}

	.row:hover,
	.row.active {
		background: var(--menu-item-hover);
	}

	.icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 20px;
		color: var(--color-ui-muted);
	}

	.row.active .icon {
		color: var(--color-text-primary);
	}

	.label {
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
</style>
