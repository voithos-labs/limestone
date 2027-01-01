<script
	lang="ts"
	generics="F extends { id: string; slug: string; parentId?: string; repo?: boolean; count?: number }"
>
	import {
		Folder as FolderIcon,
		FolderInput,
		Bookmark,
		EllipsisVertical,
		GitBranch,
		ChevronRight,
		Pencil,
		ExternalLink,
		Trash2,
		SquareArrowOutUpRight,
		Sun
	} from '@lucide/svelte';
	import Folder, { folderId, folderIdPath, folderIdSource } from '#lib/models/Folder.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import { getSource } from '#lib/models/Source.js';
	import View, {
		dirOf,
		listSavedViewJSON,
		saveViewJSON,
		type CoverArt
	} from '#lib/models/View.svelte.js';
	import { history } from '#lib/views/FaceRows.svelte.js';
	import { contextMenu, ctxMenu, type CtxEntry } from '#lib/overlays.svelte.js';
	import { folderNameProblem, nameGuard } from '#lib/util/paths.js';
	import { mark } from '#lib/overlays.svelte.js';
	import { hashColor } from '#lib/views/fieldValue.js';
	import { portal } from '#lib/util/dom.js';
	import MoveDialog from '../dialogs/MoveDialog.svelte';
	import SharedMark from '../ui/SharedMark.svelte';
	import type { Snippet } from 'svelte';
	import { revealItemInDir } from '@tauri-apps/plugin-opener';
	import {
		startMove,
		endMove,
		isMove,
		readMove,
		movingNow,
		canMoveInto,
		moveInto
	} from '#lib/views/move.svelte.js';
	import { useForToday } from '#lib/views/daily.js';
	import { appSettings } from '#lib/models/Settings.svelte.js';
	import { askDeleteFolder } from '#lib/views/confirm.svelte.js';

	// Folders as a strip of compact chips: projects first with their own icon, plain folders
	// after. Shows a few rows and tucks the rest behind a quiet "show more"
	let {
		folders,
		projects = new Map(),
		rows = 3,
		whereOf,
		onOpen,
		onOpenNewTab,
		onMakeProject,
		onChanged,
		showAll = $bindable(false),
		onHidden,
		selected = $bindable(null),
		owner,
		within,
		cards = false,
		list = false,
		detail
	}: {
		folders: F[];
		projects?: Map<string, { emoji: string; cover?: CoverArt }>;
		rows?: number;
		whereOf?: (f: F) => string; // a location hint under search
		onOpen: (f: F) => void;
		onOpenNewTab?: (f: F) => void;
		onMakeProject?: (f: F) => void; // omit to hide "Turn into project"
		onChanged?: () => void;
		showAll?: boolean; // past the row cap; the page owns the toggle
		onHidden?: (n: number) => void; // how many chips the cap is hiding
		selected?: string | null;
		owner?: string;
		within?: string | null;
		cards?: boolean;
		list?: boolean;
		detail?: Snippet<[F]>;
	} = $props();

	const oneClick = $derived(list || !!detail);

	function isRoot(id: string): boolean {
		const path = folderIdPath(id);
		return path === '' || cloudStatus.shareRoot(folderIdSource(id), path);
	}

	function canChange(id: string): boolean {
		return !isRoot(id) && cloudStatus.canChangeFolder(folderIdSource(id), folderIdPath(id));
	}

	function sharingOf(f: F) {
		const sourceId = folderIdSource(f.id);
		const inside = within?.startsWith('folder:') && folderIdSource(within) === sourceId;
		return cloudStatus.sharing(
			sourceId,
			`${folderIdPath(f.id)}/`,
			undefined,
			inside ? folderIdPath(within!) : null
		);
	}

	function onWindowPointerDown(e: PointerEvent) {
		if (!selected) return;
		if ((e.target as Element | null)?.closest?.('.folder, button, .ctx-menu')) return;
		selected = null;
	}

	function onWindowKeyDown(e: KeyboardEvent) {
		if (!selected || renamingId) return;
		if (e.key !== 'Backspace' && e.key !== 'Delete' && e.key !== 'F2') return;
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		const a = document.activeElement as HTMLElement | null;
		if (a && (a.matches('input, textarea, select') || a.isContentEditable || a.closest('.editor')))
			return;
		if (document.querySelector('.menu, .pop, .overlay, .ctx-menu, [role="dialog"]')) return;
		const f = folders.find((o) => o.id === selected);
		if (!f || !canChange(f.id)) return;
		e.preventDefault();
		if (e.key === 'F2') startRename(f);
		else void askDeleteFolder(f.id, f.slug, () => deleteFolder(f));
	}

	let overId: string | null = $state(null);

	function onDragOver(e: DragEvent, f: F) {
		if (renamingId || !isMove(e) || !canMoveInto(f.id, movingNow())) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		overId = f.id;
	}

	function onDragDrop(e: DragEvent, f: F) {
		overId = null;
		if (!isMove(e)) return;
		e.preventDefault();
		const p = readMove(e);
		if (p && canMoveInto(f.id, p))
			moveInto(f.id, p, undefined, { owner, onChanged }).then((moved) => {
				if (moved) onChanged?.();
			});
	}

	let rootEl: HTMLElement | null = $state(null);
	let moving: F | null = $state(null);
	let moveOpen = $state(false);

	function parentOf(id: string): string {
		return folderId(folderIdSource(id), dirOf(folderIdPath(id)));
	}

	async function moveTo(target: string) {
		if (!moving) return;
		const p = { kind: 'folder' as const, id: moving.id };
		if (await moveInto(target, p, undefined, { owner, onChanged })) onChanged?.();
	}

	let renamingId: string | null = $state(null);
	let draft = $state('');
	let renameEl: HTMLInputElement | null = $state(null);

	function startRename(f: F) {
		renamingId = f.id;
		draft = f.slug;
		queueMicrotask(() => {
			renameEl?.focus();
			renameEl?.select();
		});
	}

	function renameProblem(f: F): string | null {
		const name = draft.trim();
		if (name === f.slug) return null;
		const lower = name.toLowerCase();
		return folderNameProblem(
			name,
			folders.some(
				(o) => o.id !== f.id && o.parentId === f.parentId && o.slug.toLowerCase() === lower
			)
		);
	}

	async function commitRename(f: F) {
		if (renamingId !== f.id) return;
		const name = draft.trim();
		const problem = renameProblem(f);
		renamingId = null;
		if (!name || name === f.slug || problem) return;
		await rename(f, name);
	}

	async function rename(f: F, name: string) {
		const oldPath = folderIdPath(f.id);
		const dir = oldPath.includes('/') ? oldPath.slice(0, oldPath.lastIndexOf('/')) : '';
		try {
			const newId = await Folder.move(folderIdSource(f.id), oldPath, dir ? `${dir}/${name}` : name);
			if (selected === f.id) selected = newId;
			onChanged?.();
		} catch (e) {
			Folder.reportOpError(e, `${mark('folder', f.slug)} couldn't be renamed.`, () =>
				rename(f, name)
			);
		}
	}

	function onRenameKey(e: KeyboardEvent, f: F) {
		e.stopPropagation();
		if (e.key === 'Enter') commitRename(f);
		else if (e.key === 'Escape') renamingId = null;
	}

	async function deleteFolder(f: F) {
		const source = folderIdSource(f.id);
		const path = folderIdPath(f.id);
		const views =
			owner && Folder.restorable
				? (await listSavedViewJSON()).filter(
						(v) => v.unit === f.id || v.unit?.startsWith(f.id + '/')
					)
				: null;
		try {
			await Folder.delete(source, path);
			if (selected === f.id) selected = null;
			onChanged?.();
		} catch (e) {
			Folder.reportOpError(e, `${mark('folder', f.slug)} couldn't be deleted.`, () =>
				deleteFolder(f)
			);
			return;
		}
		if (!owner || !views) return;
		history.push(owner, {
			back: async () => {
				try {
					await Folder.restore(source, path);
					for (const v of views) await saveViewJSON(v);
				} catch (e) {
					Folder.reportOpError(e, `${mark('folder', f.slug)} couldn't be restored.`);
				}
				onChanged?.();
			},
			forward: async () => {
				try {
					await Folder.delete(source, path);
				} catch (e) {
					Folder.reportOpError(e, `${mark('folder', f.slug)} couldn't be deleted.`);
				}
				onChanged?.();
			},
			label: 'Folder deleted'
		});
	}

	function reveal(f: F) {
		getSource(folderIdSource(f.id))
			.then((s) => revealItemInDir(`${s.path}/${folderIdPath(f.id)}`))
			.catch(console.error);
	}

	function entries(f: F): CtxEntry[] {
		if (isRoot(f.id)) return [];
		const isProject = projects.has(f.id);
		const editable = canChange(f.id);
		const adopt = cloudStatus.canPlace(folderIdSource(f.id), folderIdPath(f.id)) && onMakeProject;
		return [
			{ label: 'Open', icon: ChevronRight, action: () => onOpen(f) },
			...(onOpenNewTab
				? [
						{
							label: 'Open in new tab',
							icon: SquareArrowOutUpRight,
							action: () => onOpenNewTab(f)
						}
					]
				: []),
			{ divider: true },
			...(editable ? [{ label: 'Rename', icon: Pencil, action: () => startRename(f) }] : []),
			...(owner && editable
				? [
						{
							label: 'Move to…',
							icon: FolderInput,
							action: () => {
								moving = f;
								moveOpen = true;
							}
						}
					]
				: []),
			{ label: 'Reveal in file manager', icon: ExternalLink, action: () => reveal(f) },
			...(owner && appSettings?.get('today.folder') !== f.id
				? [{ label: 'Use for Today', icon: Sun, action: () => void useForToday(f.id) }]
				: []),
			...(editable || (adopt && !isProject) ? [{ divider: true as const }] : []),
			...(isProject && editable
				? [
						{
							label: 'Remove project',
							icon: Bookmark,
							action: () => {
								View.forUnit(f.id, f.slug)
									.then((v) => v.unsave())
									.then(() => onChanged?.())
									.catch(console.error);
							}
						},
						{ divider: true as const }
					]
				: adopt && !isProject
					? [
							{ label: 'Turn into project', icon: Bookmark, action: () => adopt(f) },
							...(editable ? [{ divider: true as const }] : [])
						]
					: []),
			...(editable
				? [
						{
							label: 'Delete folder',
							icon: Trash2,
							danger: true,
							action: () => void askDeleteFolder(f.id, f.slug, () => deleteFolder(f))
						}
					]
				: [])
		];
	}

	const CHIP_MIN = 200;
	const GAP = 10;
	let width = $state(0);
	const perRow = $derived(Math.max(1, Math.floor((width + GAP) / (CHIP_MIN + GAP))));
	const cap = $derived(rows * perRow);
	const ordered = $derived(
		[...folders].sort(
			(a, b) =>
				Number(projects.has(b.id)) - Number(projects.has(a.id)) || a.slug.localeCompare(b.slug)
		)
	);
	const shown = $derived(showAll ? ordered : ordered.slice(0, cap));
	$effect(() => {
		onHidden?.(showAll ? 0 : Math.max(0, ordered.length - cap));
	});
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeyDown} />

<div
	class="folders"
	class:list
	class:tall={!!detail}
	data-arrows=".folder"
	bind:clientWidth={width}
	bind:this={rootEl}
>
	{#each shown as f (f.id)}
		{@const emoji = projects.get(f.id)?.emoji}
		{@const cover = cards || detail ? projects.get(f.id)?.cover : undefined}
		{@const where = whereOf?.(f) ?? ''}
		{@const root = isRoot(f.id)}
		<div
			class="folder"
			class:card={cards}
			class:covered={!!cover}
			class:over={overId === f.id}
			class:selected={selected === f.id}
			role="button"
			tabindex="-1"
			draggable={canChange(f.id) && renamingId !== f.id}
			use:ctxMenu={() => entries(f)}
			ondragstart={(e) => startMove(e, { kind: 'folder', id: f.id })}
			ondragend={endMove}
			ondragover={(e) => onDragOver(e, f)}
			ondragleave={() => {
				if (overId === f.id) overId = null;
			}}
			ondrop={(e) => onDragDrop(e, f)}
			onclick={() => {
				if (!oneClick) selected = f.id;
				else if (renamingId !== f.id) onOpen(f);
			}}
			ondblclick={() => !oneClick && renamingId !== f.id && onOpen(f)}
			onkeydown={(e) => {
				if (e.key !== 'Enter' || e.target !== e.currentTarget) return;
				e.preventDefault();
				onOpen(f);
			}}
		>
			{#if detail && !cover}
				<span class="cover plain tag-c{hashColor(f.slug)}"></span>
			{/if}
			{#if cover}
				<span
					class="cover"
					style:background-image="url('{cover.url}')"
					style:background-position="{cover.x}% {cover.y}%"
					style:background-size="{cover.z * 100}%"
				></span>
			{/if}
			{#if emoji}
				<span class="emoji">{emoji}</span>
			{:else if projects.has(f.id)}
				<Bookmark size={16} strokeWidth={1.75} />
			{:else if root}
				<FolderInput size={16} strokeWidth={1.75} />
			{:else if f.repo}
				<GitBranch size={16} strokeWidth={1.75} />
			{:else}
				<FolderIcon size={16} strokeWidth={1.75} />
			{/if}
			{#if renamingId === f.id}
				<input
					class="rename"
					class:invalid={renameProblem(f)}
					title={renameProblem(f) ?? undefined}
					type="text"
					bind:value={draft}
					bind:this={renameEl}
					use:nameGuard
					onkeydown={(e) => onRenameKey(e, f)}
					onblur={() => commitRename(f)}
					onclick={(e) => e.stopPropagation()}
					ondblclick={(e) => e.stopPropagation()}
				/>
			{:else}
				<span class="name">
					{f.slug}{#if f.count}<span class="count">{f.count}</span>{/if}{#if where}<span
							class="where"
						>
							{where}
						</span>{/if}
				</span>
				<SharedMark sharing={sharingOf(f)} />
			{/if}
			{#if !root}
				<button
					class="more"
					type="button"
					tabindex="-1"
					aria-label="More"
					onclick={(e) => {
						e.stopPropagation();
						contextMenu.showAt(e.currentTarget as HTMLElement, () => entries(f));
					}}
				>
					<EllipsisVertical size={14} strokeWidth={1.75} />
				</button>
			{/if}
			{@render detail?.(f)}
		</div>
	{/each}
</div>

{#if moving}
	<div use:portal={rootEl?.closest<HTMLElement>('.content-area')}>
		<MoveDialog
			bind:open={moveOpen}
			value={parentOf(moving.id)}
			name={moving.slug}
			folder={moving.id}
			onMove={moveTo}
		/>
	</div>
{/if}

<style>
	.folders {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(calc(200px * var(--view-zoom, 1)), 1fr));
		gap: 10px;
		font-family: var(--font-ui);
	}

	.folder {
		display: flex;
		align-items: center;
		gap: 10px;
		height: 40px;
		padding: 0 6px 0 12px;
		border-radius: 8px;
		background: var(--chip-bg);
		color: var(--color-text-primary);
		font-size: 13px;
		cursor: pointer;
		transition: background-color 80ms ease;
		zoom: var(--view-zoom, 1);
	}

	.folder:hover,
	.folder:focus-visible {
		background: var(--chip-bg-hover);
		outline: none;
	}

	.folder:focus-visible {
		box-shadow: inset 0 0 0 1.5px var(--focus-ring);
	}

	.folders.list {
		display: flex;
		flex-direction: column;
		gap: 0;
	}

	.list .folder {
		position: relative;
		height: 32px;
		padding: 0 10px;
		border-radius: 6px;
		background: transparent;
	}

	.list .folder:hover,
	.list .folder:focus-visible,
	.list .folder.over {
		background: var(--chip-bg);
	}

	.list .name {
		display: flex;
		gap: 8px;
	}

	.list .count {
		margin-left: auto;
		font-size: 12px;
		transition: opacity 80ms ease;
	}

	.list .folder:is(:hover, :focus-within) .count {
		opacity: 0;
	}

	.list .more {
		position: absolute;
		right: 3px;
	}

	:global(:where([data-narrow~='860'])) .folders.list {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(calc(170px * var(--view-zoom, 1)), 1fr));
		gap: 8px;
	}

	:global(:where([data-narrow~='860'])) .list .folder {
		height: 36px;
		padding: 0 5px 0 11px;
		border-radius: 8px;
		background: var(--chip-bg);
	}

	:global(:where([data-narrow~='860'])) .list .folder:is(:hover, :focus-visible, .over) {
		background: var(--chip-bg-hover);
	}

	:global(:where([data-narrow~='860'])) .list .name {
		display: block;
	}

	:global(:where([data-narrow~='860'])) .list .count,
	:global(:where([data-narrow~='860'])) .list .folder:is(:hover, :focus-within) .count {
		margin-left: 6px;
		font-size: 11px;
		opacity: 1;
	}

	:global(:where([data-narrow~='860'])) .list .more {
		position: static;
	}

	.folder.card {
		position: relative;
		isolation: isolate;
		overflow: hidden;
		height: 48px;
	}

	.cover {
		position: absolute;
		inset: 0;
		z-index: -1;
		background-repeat: no-repeat;
		-webkit-mask-image: linear-gradient(
			to right,
			transparent 0%,
			rgba(0, 0, 0, 0.15) 40%,
			rgba(0, 0, 0, 0.65) 70%,
			#000 100%
		);
		mask-image: linear-gradient(
			to right,
			transparent 0%,
			rgba(0, 0, 0, 0.15) 40%,
			rgba(0, 0, 0, 0.65) 70%,
			#000 100%
		);
	}

	.folders.tall {
		grid-template-columns: repeat(
			auto-fill,
			minmax(min(calc(220px * var(--view-zoom, 1)), 100%), 1fr)
		);
		gap: 12px;
	}

	.tall .folder {
		position: relative;
		isolation: isolate;
		flex-direction: column;
		align-items: stretch;
		gap: 0;
		box-sizing: border-box;
		height: auto;
		min-height: 172px;
		padding: 80px 14px 12px;
		overflow: hidden;
		border-radius: 10px;
		background: transparent;
		box-shadow: inset 0 0 0 1px var(--color-border);
	}

	.tall .folder:is(:hover, :focus-visible) {
		background: var(--chip-bg);
	}

	.tall .folder.over {
		box-shadow: inset 0 0 0 2px var(--color-accent);
	}

	.tall .cover {
		inset: 0 0 auto;
		height: 62px;
		-webkit-mask-image: none;
		mask-image: none;
	}

	.tall .cover.plain {
		background: hsl(var(--tag-h) var(--tag-s) var(--tag-bg-l));
		opacity: 0.55;
	}

	.tall .emoji,
	.tall .folder > :global(svg) {
		position: absolute;
		top: 46px;
		left: 11px;
		box-sizing: border-box;
		width: 30px;
		height: 30px;
		border-radius: 999px;
		background: var(--color-surface);
		font-size: 15px;
		line-height: 30px;
	}

	.tall .folder > :global(svg) {
		padding: 7px;
	}

	.tall .name,
	.tall .rename {
		flex: none;
		margin-bottom: 4px;
		font-size: 14px;
		font-weight: 600;
		line-height: 20px;
	}

	.tall .count {
		display: none;
	}

	.tall .more {
		position: absolute;
		top: 8px;
		right: 8px;
		background: var(--color-surface);
	}

	.folder.covered .count {
		color: inherit;
	}

	.folder.covered.selected::after,
	.folder.covered.over::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
		box-shadow: inset 0 0 0 2px var(--color-accent);
		pointer-events: none;
	}

	.folder.selected {
		background: var(--accent-a22);
	}

	.folder.selected:hover {
		background: var(--accent-a30);
	}

	.folder.over {
		background: var(--chip-bg-hover);
		box-shadow: inset 0 0 0 1.5px var(--color-accent);
	}

	.folder > :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.emoji {
		width: 16px;
		text-align: center;
		font-size: 14px;
		line-height: 1;
	}

	.name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.rename {
		flex: 1;
		min-width: 0;
		padding: 0;
		border: none;
		background: transparent;
		font: inherit;
		color: inherit;
		outline: none;
	}

	.rename.invalid {
		text-decoration: underline;
		text-decoration-color: var(--error-fg);
		text-underline-offset: 3px;
	}

	.where {
		margin-left: 6px;
		font-size: 11px;
		color: var(--color-ui-muted);
	}

	.count {
		margin-left: 6px;
		font-size: 11px;
		font-variant-numeric: tabular-nums;
		color: var(--color-ui-muted);
	}

	.more {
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
		opacity: 0;
		transition: opacity 80ms ease;
	}

	.folder:hover .more,
	.folder:focus-within .more {
		opacity: 1;
	}

	.more:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}
</style>
