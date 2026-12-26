<script lang="ts">
	import { onMount } from 'svelte';
	import { Plus } from '@lucide/svelte';
	import View, {
		coverArt,
		enclosingProject,
		listSavedViewJSON,
		type CoverArt,
		type FilterNode,
		type ViewFace,
		type ViewField
	} from '#lib/models/View.svelte.js';
	import Folder, { folderIdPath, folderIdSource } from '#lib/models/Folder.js';
	import { onSourceReconciled } from '#lib/models/Source.js';
	import { palette } from '#lib/overlays.svelte.js';
	import { foldersHidden } from '#lib/models/Settings.svelte.js';
	import FolderChips from '../FolderChips.svelte';
	import ListFace from './ListFace.svelte';
	import ProjectDue from '../ProjectDue.svelte';

	let {
		view,
		face,
		scope = null,
		canAdd = false,
		onOpenRow,
		onOpenUnit,
		onNew,
		onNewFolder,
		onMakeProject
	}: {
		view: View;
		face: ViewFace;
		scope?: FilterNode | null;
		canAdd?: boolean;
		onOpenRow?: (rowId: string, newTab?: boolean | 'side') => void;
		onOpenUnit?: (id: string, name: string, newTab?: boolean) => void;
		onNew?: (field?: ViewField, value?: unknown) => void;
		onNewFolder?: () => void;
		onMakeProject?: (id: string, name: string) => void;
	} = $props();

	let folders: Folder[] = $state([]);
	let projects: Map<string, { emoji: string; cover?: CoverArt }> = $state(new Map());
	let saved: Set<string> = $state(new Set());
	let loaded = $state(false);
	let listed = $state(false);
	let settled = $state(false);
	$effect(() => {
		if (loaded && listed) settled = true;
	});
	let list: ListFace | null = $state(null);

	const base = $derived(view.subfolder ?? view.unit ?? '');
	const basePath = $derived(folderIdPath(base));

	async function load() {
		if (!view.unit?.startsWith('folder:')) return void (loaded = true);
		try {
			const [all, views] = await Promise.all([Folder.list(), listSavedViewJSON()]);
			const inside = views.filter(
				(v) => v.unit?.startsWith('folder:') && enclosingProject(v.unit, views)?.unit === view.unit
			);
			const next = await Promise.all(
				inside.map(async (v) => {
					const art = v.cover && !v.cover_hidden ? await coverArt(v.unit, v.cover) : null;
					return [v.unit!, { emoji: v.emoji ?? '', cover: art ?? undefined }] as const;
				})
			);
			projects = new Map(next);
			saved = new Set(views.map((v) => v.unit ?? ''));
			folders = all;
		} catch (e) {
			console.error('load subprojects failed', e);
		} finally {
			loaded = true;
		}
	}

	onMount(() => {
		void load();
		const timer = setTimeout(() => (settled = true), 400);
		return () => clearTimeout(timer);
	});
	$effect(() => onSourceReconciled(() => void load()));

	const query = $derived(((view.state.search as string | undefined) ?? '').trim().toLowerCase());
	const under = $derived(
		folders.filter(
			(f) =>
				folderIdSource(f.id) === folderIdSource(base) &&
				f.id !== base &&
				folderIdPath(f.id).startsWith(basePath ? `${basePath}/` : '') &&
				f.slug.toLowerCase().includes(query)
		)
	);
	const shown = $derived(under.filter((f) => projects.has(f.id)));
	const plain = $derived(
		foldersHidden() ? [] : under.filter((f) => !saved.has(f.id) && (query || f.parentId === base))
	);
	const addable = $derived(canAdd && !query);

	function relDir(f: Folder): string {
		const path = folderIdPath(f.id);
		const rel = basePath ? path.slice(basePath.length + 1) : path;
		return rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
	}

	export function reload() {
		void load();
		void list?.reload();
	}
</script>

{#snippet due(f: Folder)}
	<ProjectDue {view} unit={f.id} {onOpenRow} />
{/snippet}

<div class="projects-face" class:settled>
	{#if loaded && (shown.length > 0 || addable)}
		<header>
			<span>Projects</span>
			{#if addable}
				<button
					type="button"
					title="New project"
					aria-label="New project"
					onclick={() => palette.showProjects(base)}
				>
					<Plus size={14} strokeWidth={2} />
				</button>
			{/if}
		</header>
		<FolderChips
			folders={shown}
			{projects}
			rows={Infinity}
			detail={due}
			onOpen={(f) => onOpenUnit?.(f.id, f.slug, true)}
			onChanged={load}
			owner={view.id}
			within={view.subfolder ?? view.unit}
		/>
	{/if}
	{#if loaded && !foldersHidden() && (plain.length > 0 || (onNewFolder && !query))}
		<header>
			<span>Folders</span>
			{#if onNewFolder && !query}
				<button type="button" title="New folder" aria-label="New folder" onclick={onNewFolder}>
					<Plus size={14} strokeWidth={2} />
				</button>
			{/if}
		</header>
		<FolderChips
			folders={plain}
			rows={Infinity}
			whereOf={(f) => (query ? relDir(f) : '')}
			onOpen={(f) => (view.state.folder = f.id)}
			onOpenNewTab={(f) => onOpenUnit?.(f.id, f.slug, true)}
			onMakeProject={onMakeProject && ((f) => onMakeProject(f.id, f.slug))}
			onChanged={load}
			owner={view.id}
			within={view.subfolder ?? view.unit}
		/>
	{/if}
	<header class="files"><span>Files</span></header>
	<ListFace
		bind:this={list}
		{view}
		{face}
		{scope}
		{onOpenRow}
		{onNew}
		autoFocus={false}
		moveable
		onTotal={() => (listed = true)}
	/>
</div>

<style>
	.projects-face {
		font-family: var(--font-ui);
		transition: opacity 120ms ease-out;
	}

	.projects-face:not(.settled) {
		height: 0;
		overflow: hidden;
		opacity: 0;
	}

	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		height: 24px;
		margin: 26px 0 8px;
		font-size: 12px;
		font-weight: 500;
		color: var(--color-ui-muted);
		zoom: var(--view-zoom, 1);
	}

	header:first-child {
		margin-top: 0;
	}

	header.files {
		margin-bottom: 0;
	}

	header button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border: none;
		border-radius: 5px;
		background: transparent;
		color: inherit;
		cursor: pointer;
	}

	header button:hover {
		background: var(--chip-bg);
		color: var(--color-text-primary);
	}
</style>
