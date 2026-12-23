<script lang="ts">
	import { onMount } from 'svelte';
	import { Plus } from '@lucide/svelte';
	import View, {
		coverArt,
		enclosingProject,
		listSavedViewJSON,
		type CoverArt
	} from '#lib/models/View.svelte.js';
	import Folder, { folderIdPath, folderIdSource } from '#lib/models/Folder.js';
	import { onSourceReconciled } from '#lib/models/Source.js';
	import { applyProjectTemplate } from '#lib/views/project.svelte.js';
	import { folderNameProblem, nameGuard } from '#lib/util/paths.js';
	import { mark } from '#lib/overlays.svelte.js';
	import FolderChips from '../FolderChips.svelte';
	import ProjectDue from '../ProjectDue.svelte';

	let {
		view,
		canAdd = false,
		onOpenRow,
		onOpenUnit
	}: {
		view: View;
		canAdd?: boolean;
		onOpenRow?: (rowId: string, newTab?: boolean | 'side') => void;
		onOpenUnit?: (id: string, name: string, newTab?: boolean) => void;
	} = $props();

	let folders: Folder[] = $state([]);
	let projects: Map<string, { emoji: string; cover?: CoverArt }> = $state(new Map());
	let loaded = $state(false);

	const base = $derived(view.subfolder ?? view.unit ?? '');
	const basePath = $derived(folderIdPath(base));

	async function load() {
		if (!view.unit?.startsWith('folder:')) return void (loaded = true);
		try {
			const [all, saved] = await Promise.all([Folder.list(), listSavedViewJSON()]);
			const inside = saved.filter(
				(v) => v.unit?.startsWith('folder:') && enclosingProject(v.unit, saved)?.unit === view.unit
			);
			const next = await Promise.all(
				inside.map(async (v) => {
					const art = v.cover && !v.cover_hidden ? await coverArt(v.unit, v.cover) : null;
					return [v.unit!, { emoji: v.emoji ?? '', cover: art ?? undefined }] as const;
				})
			);
			projects = new Map(next);
			folders = all;
		} catch (e) {
			console.error('load subprojects failed', e);
		} finally {
			loaded = true;
		}
	}

	onMount(load);
	$effect(() => onSourceReconciled(() => void load()));

	const query = $derived(((view.state.search as string | undefined) ?? '').trim().toLowerCase());
	const here = $derived(
		folders.filter(
			(f) =>
				projects.has(f.id) &&
				f.id !== base &&
				folderIdPath(f.id).startsWith(basePath ? `${basePath}/` : '')
		)
	);
	const shown = $derived(here.filter((f) => f.slug.toLowerCase().includes(query)));

	let draft = $state('');
	let creating = $state(false);
	const problem = $derived(
		draft.trim()
			? folderNameProblem(
					draft.trim(),
					folders.some(
						(f) => f.parentId === base && f.slug.toLowerCase() === draft.trim().toLowerCase()
					)
				)
			: null
	);

	async function create(name = draft.trim()) {
		if (!name || problem || creating) return;
		creating = true;
		try {
			const made = await Folder.create(
				name,
				folderIdSource(base),
				basePath ? { id: base, path: basePath } : undefined
			);
			const next = await View.forUnit(made.id, made.slug);
			applyProjectTemplate(next, 'project');
			await next.save();
			draft = '';
			await load();
		} catch (e) {
			Folder.reportOpError(e, `${mark('project', name)} couldn't be created.`, () => create(name));
		} finally {
			creating = false;
		}
	}

	export function reload() {
		void load();
	}
</script>

{#snippet due(f: Folder)}
	<ProjectDue {view} unit={f.id} {onOpenRow} />
{/snippet}

<div class="projects-face">
	<FolderChips
		folders={shown}
		{projects}
		rows={Infinity}
		detail={due}
		onOpen={(f) => onOpenUnit?.(f.id, f.slug, true)}
		onChanged={load}
		owner={view.id}
	/>
	{#if loaded && query && shown.length === 0}
		<p class="none">No projects match</p>
	{:else if loaded && !query && canAdd}
		<label class="new" class:first={here.length === 0}>
			<Plus size={16} strokeWidth={1.75} />
			<input
				type="text"
				placeholder={here.length ? 'New project' : 'Name the first project in here'}
				class:invalid={!!problem}
				title={problem ?? undefined}
				bind:value={draft}
				use:nameGuard
				onkeydown={(e) => {
					if (e.key === 'Enter') void create();
					else if (e.key === 'Escape') {
						draft = '';
						e.currentTarget.blur();
					}
				}}
			/>
		</label>
	{:else if loaded && !query && here.length === 0}
		<p class="none">No projects in here yet</p>
	{/if}
</div>

<style>
	.projects-face {
		padding-top: 6px;
		font-family: var(--font-ui);
	}

	.new {
		display: flex;
		align-items: center;
		gap: 10px;
		height: 44px;
		margin-top: 14px;
		padding: 0 16px;
		border: 1px dashed var(--color-border);
		border-radius: 10px;
		color: var(--color-ui-muted);
		cursor: text;
	}

	.new.first {
		margin-top: 0;
	}

	.new:hover,
	.new:focus-within {
		background: var(--chip-bg);
	}

	.new input {
		flex: 1;
		min-width: 0;
		padding: 0;
		border: none;
		background: transparent;
		font: inherit;
		font-size: 14px;
		color: var(--color-text-primary);
		outline: none;
	}

	.new input::placeholder {
		color: var(--color-ui-muted);
	}

	.new input.invalid {
		text-decoration: underline;
		text-decoration-color: var(--error-fg);
		text-underline-offset: 3px;
	}

	.none {
		margin: 40px 0;
		text-align: center;
		font-size: 13px;
		color: var(--color-ui-muted);
	}
</style>
