<script lang="ts">
	import { floatingOpen } from '#lib/focus.js';
	import { untrack } from 'svelte';
	import type Session from '#lib/models/Session.svelte.js';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import { resolveWindowStyle } from '#lib/services/platform.js';
	import HomePage from '../pages/HomePage.svelte';
	import TodayPage from '../pages/TodayPage.svelte';
	import SharedPage from '../pages/SharedPage.svelte';
	import SettingsPage from '../pages/SettingsPage.svelte';
	import ViewPage from '../pages/ViewPage.svelte';
	import FolderPage from '../pages/FolderPage.svelte';
	import LicensesPage from '../pages/LicensesPage.svelte';
	import DocumentEditor from '../editor/DocumentEditor.svelte';
	import PdfViewer from '../pdf/PdfViewer.svelte';
	import UndoHint from '../overlays/UndoHint.svelte';
	import ManualSortDialog from '../dialogs/ManualSortDialog.svelte';
	import RepeatDialog from '../dialogs/RepeatDialog.svelte';
	import ConfirmDialog from '../dialogs/ConfirmDialog.svelte';
	import { confirmPrompt } from '#lib/views/confirm.svelte.js';

	let {
		editor,
		session
	}: {
		editor: EditorState;
		session: Session;
	} = $props();

	const BREAKPOINTS = [1040, 860, 680, 560];

	const tab = $derived(editor.focusedTab);
	const active = $derived(session.active === editor);
	const railed = $derived(
		session.railed &&
			resolveWindowStyle(session.settings.get<string>('appearance.window_style') ?? null) !==
				'macos'
	);
	const leads = $derived(!!tab && tab === editor.strip[0]);
	const flush = $derived(leads && (railed || editor !== session.editors[0]));
	let el: HTMLElement | undefined = $state();
	let docEditor: DocumentEditor | undefined = $state();
	let focusSeen = 0;

	$effect(() => {
		const node = el;
		if (!node) return;
		const observer = new ResizeObserver(() => {
			const r = node.getBoundingClientRect();
			node.style.setProperty('--pane-left', `${r.left}px`);
			node.style.setProperty('--pane-width', `${r.width}px`);
			node.style.setProperty('--pane-height', `${r.height}px`);
			node.dataset.narrow = BREAKPOINTS.filter((w) => r.width <= w).join(' ');
		});
		observer.observe(node);
		return () => observer.disconnect();
	});

	$effect(() => {
		const signal = session.focusSignal;
		if (signal === focusSeen) return;
		focusSeen = signal;
		if (!active || !el || el.contains(document.activeElement)) return;
		(document.activeElement as HTMLElement | null)?.blur();
		untrack(() => void docEditor?.focusCaret());
	});
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key !== 'Enter' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
		if (!active || !docEditor || document.activeElement !== document.body || floatingOpen()) return;
		e.preventDefault();
		void docEditor.focusCaret();
	}}
/>

<main
	class="content-area"
	class:active
	class:leads
	class:flush
	bind:this={el}
	onpointerdowncapture={() => session.activate(editor)}
	onfocusin={() => session.activate(editor)}
>
	{#if tab}
		{#key `${tab.id}:${TabState.idOf(tab.content)}`}
			{#if tab.content.type === 'view' && tab.content.view.unit?.startsWith('folder:') && tab.content.view.temporary}
				<FolderPage view={tab.content.view} {tab} {editor} settings={session.settings} />
			{:else if tab.content.type === 'view'}
				<ViewPage view={tab.content.view} {tab} {editor} settings={session.settings} />
			{:else if tab.content.type === 'markdown'}
				<DocumentEditor bind:this={docEditor} {tab} {editor} settings={session.settings} showSync />
			{:else if tab.content.type === 'pdf'}
				<PdfViewer {tab} {editor} />
			{:else if tab.content.type === 'home'}
				<HomePage {editor} settings={session.settings} />
			{:else if tab.content.type === 'today'}
				<TodayPage {editor} settings={session.settings} />
			{:else if tab.content.type === 'shared'}
				<SharedPage {editor} settings={session.settings} />
			{:else if tab.content.type === 'licenses'}
				<LicensesPage {tab} />
			{/if}
		{/key}
	{:else if editor.focused?.kind === 'settings'}
		<SettingsPage viewTab={session.getViewTab('settings')} {session} />
	{:else if editor.focused?.kind === 'account' || editor.focused?.kind === 'sources'}
		{@const page = editor.focused.kind}
		{#key page}
			<SettingsPage viewTab={session.getViewTab(page)} {session} {page} />
		{/key}
	{:else}
		<div class="panel-placeholder">No document selected</div>
	{/if}
	{#if active}
		<UndoHint settings={session.settings} />
		<ManualSortDialog />
		<RepeatDialog />
		<ConfirmDialog
			bind:open={() => !!confirmPrompt.current, (on) => !on && confirmPrompt.close()}
			title={confirmPrompt.current?.title ?? ''}
			body={confirmPrompt.current?.body ?? ''}
			action={confirmPrompt.current?.action ?? 'Delete'}
			danger
			onConfirm={() => confirmPrompt.current?.run()}
		/>
	{/if}
</main>

<style>
	.content-area {
		position: relative;
		min-width: 0;
		margin: 0 3px 12px;
		--pane-radius: 8px;
		background: var(--color-surface);
		border-radius: var(--pane-radius);
		overflow: hidden;
	}

	.content-area:first-of-type {
		margin-left: var(--pane-inset-left, 12px);
	}

	.content-area:last-of-type {
		margin-right: 12px;
	}

	.content-area.flush {
		--pane-radius: 0 8px 8px 8px;
	}

	.panel-placeholder {
		display: flex;
		align-items: center;
		justify-content: center;
		height: 100%;
		color: var(--color-ui-muted);
		font-size: 14px;
		text-transform: capitalize;
	}
</style>
