<script lang="ts">
	import { modal } from '#lib/focus.js';
	import { clickAway, describeError } from '#lib/overlays.svelte.js';
	import {
		createSource,
		isEmptyDir,
		listDirs,
		listSources,
		makeDir,
		setDefaultSource,
		sourceName,
		updateSource,
		updateSourcePath,
		type Source
	} from '#lib/models/Source.js';
	import { relocateSource } from '#lib/services/cloud.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import { open as openDialog } from '@tauri-apps/plugin-dialog';
	import { ChevronDown, Folder, TriangleAlert } from '@lucide/svelte';
	import { slide } from 'svelte/transition';
	import Toggle from '../ui/Toggle.svelte';
	import FolderValueEditor from '../views/editors/FolderValueEditor.svelte';

	let {
		open = $bindable(false),
		mode,
		source = null,
		missing = false,
		onSaved
	}: {
		open: boolean;
		mode: 'create' | 'edit';
		source?: Source | null;
		missing?: boolean;
		onSaved: () => void;
	} = $props();

	let folderPath = $state('');
	let noteLocation = $state('');
	let assetLocation = $state('assets');
	let setAsDefault = $state(false);
	let error = $state('');
	let busy = $state(false);
	let waiting = $state(false);
	let moveTo = $state('');
	let moveNote = $state('');
	let joinWith: Source | null = $state(null);
	let combining = $state(false);
	let guest = $state(false);

	let wasOpen = false;
	$effect(() => {
		if (open && !wasOpen) {
			wasOpen = true;
			error = '';
			busy = false;
			moveTo = '';
			moveNote = '';
			joinWith = null;
			if (mode === 'edit' && source) {
				folderPath = source.path;
				noteLocation = source.note_location;
				assetLocation = source.asset_location;
			} else {
				folderPath = '';
				noteLocation = '';
				assetLocation = 'assets';
				setAsDefault = false;
				listSources()
					.then((ss) => (setAsDefault = ss.length === 0))
					.catch(() => {});
			}
		}
		if (!open) wasOpen = false;
	});

	async function chooseFolder() {
		const sel = await openDialog({ directory: true, multiple: false });
		if (typeof sel === 'string') {
			folderPath = sel;
			noteLocation = '';
			assetLocation = 'assets';
		}
	}

	const flat = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
	const within = (a: string, b: string) => a === b || a.startsWith(`${b}/`);

	async function pickMove() {
		const sel = await openDialog({ directory: true, multiple: false });
		if (typeof sel !== 'string' || !source) return;
		error = '';
		moveTo = '';
		moveNote = '';
		joinWith = null;
		const to = flat(sel);
		const from = flat(source.path);
		if (to === from) return;
		if (within(to, from) || within(from, to)) {
			error = 'Choose a folder outside this source.';
			return;
		}
		const others = (await listSources()).filter((s) => s.id !== source.id);
		const at = others.find((s) => flat(s.path) === to);
		const near = others.find(
			(s) => s !== at && (within(to, flat(s.path)) || within(flat(s.path), to))
		);
		if (near) {
			error = `That folder overlaps the source ${sourceName(near)}. Choose a different folder.`;
			return;
		}
		if (at?.synced && source.synced) {
			error = `${sourceName(at)} also syncs, and two synced sources can't be combined.`;
			return;
		}
		const empty = !at && (await isEmptyDir(sel));
		moveTo = sel;
		joinWith = at ?? null;
		guest = !!at?.synced;
		combining = !empty;
		moveNote = guest
			? `${sourceName(at!)} is a synced source in this folder. Saving moves this source's notes into it, and they sync as part of ${sourceName(at!)}. If two files share a name, both are kept.`
			: at
				? `${sourceName(at)} is already a source in this folder. Saving combines the two there as ${sourceName(source)}. If two files share a name, both are kept.`
				: empty
					? "Saving moves this source's files to this folder."
					: 'This folder already has files. Saving combines them with this source. If two files share a name, both are kept.';
	}

	async function relocate() {
		const sel = await openDialog({ directory: true, multiple: false });
		if (typeof sel !== 'string' || !source) return;
		error = '';
		busy = true;
		try {
			await updateSourcePath(source.id, sel);
			folderPath = sel;
			onSaved();
		} catch (e) {
			error = describeError(
				e,
				"That folder couldn't be used. Check that it exists and Limestone can open it."
			);
		}
		busy = false;
	}

	let noteMenuOpen = $state(false);
	let noteMenuAnchor: HTMLElement | null = $state(null);
	let assetMenuOpen = $state(false);
	let assetMenuAnchor: HTMLElement | null = $state(null);

	function dirNode(rel: string) {
		const parts = rel.split('/');
		return {
			id: rel,
			slug: parts[parts.length - 1],
			parentId: parts.length > 1 ? parts.slice(0, -1).join('/') : undefined,
			accessedAt: new Date(0)
		};
	}

	async function loadFsFolders() {
		if (!folderPath) return [];
		return (await listDirs(folderPath)).map(dirNode);
	}

	async function createFsFolder(name: string, parent: { id: string; path: string } | null) {
		const rel = parent ? `${parent.id}/${name}` : name;
		await makeDir(folderPath, rel);
		return dirNode(rel);
	}

	async function submit() {
		error = '';
		const config = {
			note_location: noteLocation.trim(),
			asset_location: assetLocation.trim() || 'assets'
		};
		busy = true;
		try {
			if (mode === 'create') {
				if (!folderPath) {
					error = 'Choose a folder';
					busy = false;
					return;
				}
				const title = folderPath.split(/[\\/]/).filter(Boolean).pop() || 'Untitled';
				const created = await createSource(folderPath, title, config);
				if (setAsDefault) await setDefaultSource(created.id);
			} else if (source) {
				const joined = !!moveTo && guest;
				if (moveTo) {
					const kept = guest && joinWith ? joinWith.id : source.id;
					waiting = cloudStatus.sources.get(kept)?.phase === 'syncing';
					await relocateSource(source.id, moveTo, joinWith?.id, guest);
				}
				if (!joined) await updateSource(source.id, config);
			}
			onSaved();
			open = false;
		} catch (e) {
			error =
				typeof e === 'string'
					? e
					: describeError(
							e,
							"The source couldn't be saved. Check that the folder exists and Limestone can open it."
						);
		}
		busy = false;
		waiting = false;
	}

	function onKey(e: KeyboardEvent) {
		if (noteMenuOpen || assetMenuOpen) return;
		if (e.key === 'Escape') open = false;
		else if (e.key === 'Enter' && !busy) submit();
	}
</script>

{#if open}
	<div
		class="overlay dialog-layer"
		onclick={clickAway(() => (open = false))}
		onkeydown={onKey}
		role="presentation"
	>
		<div
			class="dialog"
			onclick={(e) => e.stopPropagation()}
			onkeydown={onKey}
			use:modal
			role="dialog"
			tabindex="-1"
		>
			<h3 class="title">
				{mode === 'create' ? 'Add source' : sourceName(source ?? { path: '', title: '' })}
			</h3>

			{#if mode === 'edit' && missing}
				<div class="info-card">
					<TriangleAlert size={15} strokeWidth={1.75} />
					<div class="mc-body">
						<span class="mc-title">Source folder unavailable</span>
						<span class="mc-text">
							The folder couldn't be found. If it moved, point this source at its new location; your
							notes stay indexed either way.
						</span>
						<button class="btn mc-btn" type="button" disabled={busy} onclick={relocate}>
							Update location…
						</button>
					</div>
				</div>
			{/if}

			<div class="field">
				<span class="label">Folder</span>
				{#if mode === 'create'}
					<button
						class="folder-pick"
						class:empty={!folderPath}
						type="button"
						onclick={chooseFolder}
					>
						<Folder size={14} />
						<span class="folder-text" class:placeholder={!folderPath}>
							{folderPath || 'Choose folder…'}
						</span>
					</button>
				{:else if missing}
					<div class="folder-static" title={folderPath}>{folderPath}</div>
				{:else}
					<button
						class="folder-pick"
						type="button"
						title={moveTo || folderPath}
						disabled={busy}
						onclick={pickMove}
					>
						<Folder size={14} />
						<span class="folder-text">{moveTo || folderPath}</span>
					</button>
					{#if moveNote}<span class="move-note">{moveNote}</span>{/if}
				{/if}
			</div>

			<div class="field">
				<span class="label">Default note location</span>
				<button
					class="folder-pick"
					type="button"
					bind:this={noteMenuAnchor}
					disabled={!folderPath}
					onclick={() => (noteMenuOpen = true)}
				>
					<Folder size={14} />
					<span class="folder-text grow">{noteLocation || '(source root)'}</span>
					<ChevronDown size={14} />
				</button>
			</div>

			<div class="field">
				<span class="label">Asset location</span>
				<button
					class="folder-pick"
					type="button"
					bind:this={assetMenuAnchor}
					disabled={!folderPath}
					onclick={() => (assetMenuOpen = true)}
				>
					<Folder size={14} />
					<span class="folder-text grow">{assetLocation}</span>
					<ChevronDown size={14} />
				</button>
			</div>

			{#if folderPath}
				<div class="options" transition:slide={{ duration: 160 }}>
					{#if mode === 'create'}
						<div class="option-card">
							<div class="oc-text">
								<span class="oc-title">Set as home</span>
								<span class="oc-desc">New notes are created here by default.</span>
							</div>
							<Toggle bind:checked={setAsDefault} />
						</div>
					{/if}
				</div>
			{/if}

			{#if error}<p class="err">{error}</p>{/if}

			<div class="actions">
				<button class="btn" type="button" onclick={() => (open = false)}>Cancel</button>
				<button class="btn primary" type="button" disabled={busy} onclick={submit}>
					{mode === 'create'
						? 'Create'
						: !moveTo
							? 'Save'
							: busy
								? waiting
									? 'Finishing the current sync…'
									: 'Moving…'
								: combining
									? 'Combine'
									: 'Move'}
				</button>
			</div>

			<FolderValueEditor
				bind:open={noteMenuOpen}
				anchor={noteMenuAnchor}
				value={noteLocation || null}
				rootOption={true}
				rootLabel="(source root)"
				placement="below"
				loadFolders={loadFsFolders}
				onCreateFolder={createFsFolder}
				onChange={(id, path) => (noteLocation = id ? (path ?? id) : '')}
			/>

			<FolderValueEditor
				bind:open={assetMenuOpen}
				anchor={assetMenuAnchor}
				value={assetLocation === 'assets' ? null : assetLocation}
				rootOption={true}
				rootLabel="assets (default)"
				placement="below"
				loadFolders={loadFsFolders}
				onCreateFolder={createFsFolder}
				onChange={(id, path) => (assetLocation = id ? (path ?? id) : 'assets')}
			/>
		</div>
	</div>
{/if}

<style>
	.dialog {
		--w: min(420px, 100vw - 32px);
		padding: 20px;
	}

	.title {
		margin: 0 0 16px;
		font-size: 15px;
		font-weight: 600;
		letter-spacing: -0.01em;
		color: var(--color-text-primary);
	}

	.info-card {
		display: flex;
		align-items: flex-start;
		gap: 10px;
		margin-bottom: 16px;
		padding: 10px 12px;
		border-radius: 8px;
		background: var(--chip-bg);
		color: var(--color-ui-muted);
	}

	.info-card > :global(svg) {
		flex-shrink: 0;
		margin-top: 2px;
	}

	.mc-body {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
	}

	.mc-title {
		font-size: 13px;
		font-weight: 600;
		color: var(--color-text-primary);
	}

	.mc-text {
		font-size: 12px;
		line-height: 1.4;
	}

	.mc-btn {
		align-self: flex-start;
		margin-top: 6px;
		background: var(--color-bg);
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: 5px;
		margin-bottom: 14px;
	}

	.label {
		font-size: 12px;
		font-weight: 500;
		color: var(--color-ui-muted);
	}

	.folder-pick,
	.folder-static {
		display: flex;
		align-items: center;
		width: 100%;
		height: 32px;
		box-sizing: border-box;
		padding: 0 10px;
		border: none;
		border-radius: 8px;
		background: var(--chip-bg);
		color: var(--color-text-primary);
		font-family: var(--font-ui);
		font-size: 13px;
		transition: background-color 120ms ease;
	}

	.folder-pick {
		gap: 8px;
		text-align: left;
		cursor: pointer;
		color: var(--color-ui-muted);
	}

	.folder-pick:hover:not(:disabled) {
		background: var(--chip-bg-hover);
	}

	.folder-text {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--color-text-primary);
	}

	.folder-text.placeholder {
		color: var(--color-text-primary);
	}

	.folder-pick.empty {
		color: var(--color-text-primary);
	}

	.folder-text.grow {
		flex: 1;
	}

	.folder-pick:disabled {
		opacity: 0.55;
		cursor: default;
	}

	.folder-static {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--color-ui-muted);
		cursor: default;
	}

	.options {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin: 6px 0 18px;
	}

	.option-card {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		padding: 10px 12px;
		border-radius: 8px;
		background: var(--chip-bg);
	}

	.oc-text {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.oc-title {
		font-size: 13px;
		font-weight: 500;
		color: var(--color-text-primary);
	}

	.oc-desc {
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.move-note {
		font-size: 12px;
		line-height: 1.45;
		color: var(--color-ui-muted);
	}

	.err {
		margin: 0 0 12px;
		font-size: 12px;
		color: var(--error-fg);
	}

	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 4px;
	}

	.btn {
		height: 32px;
		padding: 0 14px;
		border: none;
		border-radius: 8px;
		background: transparent;
		color: var(--color-text-secondary);
		font-family: var(--font-ui);
		font-size: 13px;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.btn:hover:not(:disabled) {
		background: var(--chip-bg);
		color: var(--color-text-primary);
	}

	.btn.primary {
		background: var(--color-accent);
		color: var(--color-accent-contrast);
		font-weight: 600;
	}

	.btn.primary:hover:not(:disabled) {
		background: var(--color-accent);
		color: var(--color-accent-contrast);
		filter: brightness(1.08);
	}

	.btn:disabled {
		opacity: 0.5;
		cursor: default;
	}
</style>
