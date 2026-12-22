<script lang="ts">
	import type Session from '#lib/models/Session.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import View from '#lib/models/View.svelte.js';
	import { getViewIcon } from '#lib/views/filterDisplay.js';
	import { openProjectSetup } from '#lib/views/project.svelte.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import { cloudAccount, displayName } from '#lib/services/cloud.js';
	import { getCurrentWindow } from '@tauri-apps/api/window';
	import Avatar from '../ui/Avatar.svelte';
	import { GripVertical, House, Users, FolderInput, Plus, Settings, CircleUser } from '@lucide/svelte';

	let { session, grip }: { session: Session; grip: boolean } = $props();

	const editor = $derived(session.editors[0]);
	const shown = $derived(editor.focusedTab?.content);

	let projects: View[] = $state([]);
	let account = $state<{ url: string; email: string; id: string } | null>(null);
	let name = $state('');

	$effect(() => {
		void editor.focused;
		View.listSaved()
			.then((saved) => {
				projects = saved
					.filter((v) => !v.builtin)
					.sort((a, b) => a.slug.localeCompare(b.slug));
			})
			.catch((e) => console.error('rail projects failed', e));
	});

	$effect(() => {
		void cloudStatus.signedIn;
		void editor.focused;
		displayName()
			.then((n) => (name = n))
			.catch(() => {});
		cloudAccount()
			.then((a) => (account = a))
			.catch(() => (account = null));
	});

	function show(tab: TabState) {
		session.activate(editor, true);
		editor.showPreview(tab);
	}

	function openProject(v: View, e: MouseEvent) {
		session.activate(editor, true);
		if (e.ctrlKey || e.metaKey) editor.openView(v);
		else editor.showPreview(TabState.forView(v));
	}

	function openPage(kind: 'account' | 'sources' | 'settings') {
		session.activate(editor, true);
		editor.focusTab({ kind });
	}

	function drag(e: MouseEvent) {
		if ((e.target as HTMLElement).closest('button')) return;
		getCurrentWindow().startDragging();
	}
</script>

<aside class="rail" onmousedown={drag} role="presentation">
	{#if grip}
		<div class="grip"><GripVertical size={16} /></div>
	{/if}
	<div class="items">
		<div class="rule top"></div>
		<button
			class="item"
			class:active={shown?.type === 'home'}
			title="Home"
			tabindex="-1"
			onclick={() => show(TabState.forHome())}
		>
			<House size={16} />
		</button>
		<button
			class="item"
			class:active={shown?.type === 'shared'}
			title="Shared"
			tabindex="-1"
			onclick={() => show(TabState.forShared())}
		>
			<Users size={16} />
		</button>
		<div class="rule"></div>
		{#each projects as v (v.id)}
			{@const Icon = getViewIcon(v)}
			<button
				class="item"
				class:active={shown?.type === 'view' && shown.view.id === v.id}
				title={v.slug}
				tabindex="-1"
				onclick={(e) => openProject(v, e)}
			>
				{#if v.emoji}<span class="emoji">{v.emoji}</span>{:else}<Icon size={16} />{/if}
			</button>
		{/each}
		<button
			class="item add"
			title="New project"
			tabindex="-1"
			onclick={() => openProjectSetup(editor)}
		>
			<Plus size={16} />
		</button>
	</div>
	<div class="fixed">
		<button
			class="item"
			class:active={editor.isTabFocused({ kind: 'account' })}
			title={account ? name || account.email : 'Account'}
			tabindex="-1"
			onclick={() => openPage('account')}
		>
			{#if account}
				<Avatar seed={account.id} name={name || account.email} size={22} />
			{:else}
				<CircleUser size={17} />
			{/if}
		</button>
		<button
			class="item"
			class:active={editor.isTabFocused({ kind: 'sources' })}
			title="Sources"
			tabindex="-1"
			onclick={() => openPage('sources')}
		>
			<FolderInput size={16} />
		</button>
		<button
			class="item"
			class:active={editor.isTabFocused({ kind: 'settings' })}
			title="Settings"
			tabindex="-1"
			onclick={() => openPage('settings')}
		>
			<Settings size={16} />
		</button>
	</div>
</aside>

<style>
	.rail {
		display: flex;
		flex-direction: column;
		align-items: center;
		min-height: 0;
		padding-bottom: 26px;
	}

	.grip {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 100%;
		height: var(--nav-bar-height);
		padding-top: 4px;
		color: var(--color-ui-muted);
		cursor: grab;
	}

	.items {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 4px;
		flex: 1;
		min-height: 0;
		width: 100%;
		padding-top: 8px;
		overflow-y: auto;
		scrollbar-width: none;
	}

	.items::-webkit-scrollbar {
		display: none;
	}

	.fixed {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 4px;
		flex-shrink: 0;
		width: 100%;
		padding-top: 8px;
	}

	.item {
		margin-left: 6px;
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 34px;
		height: 32px;
		padding: 0;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--color-ui-muted);
		font: inherit;
		cursor: pointer;
		position: relative;
	}

	.item:hover {
		background: var(--chip-bg);
		color: var(--color-ui-dulled);
	}

	.item.active {
		align-self: flex-end;
		width: 42px;
		padding-right: 8px;
		border-radius: 6px 0 0 6px;
		background: var(--color-surface);
		color: var(--color-text-secondary);
	}

	.item.active::before,
	.item.active::after {
		content: '';
		position: absolute;
		right: 0;
		width: 5px;
		height: 5px;
	}

	.item.active::before {
		top: -5px;
		background: radial-gradient(circle at 0 0, transparent 4.5px, var(--color-surface) 5px);
	}

	.item.active::after {
		bottom: -5px;
		background: radial-gradient(circle at 0 100%, transparent 4.5px, var(--color-surface) 5px);
	}

	.item.add {
		color: var(--color-ui-dulled);
	}

	.emoji {
		font-size: 15px;
		line-height: 1;
	}

	.rule {
		flex-shrink: 0;
		width: 18px;
		height: 1px;
		margin: 4px 0 4px 14px;
		background: var(--color-border);
	}

	.rule.top {
		margin-top: 0;
		margin-bottom: 10px;
	}
</style>
