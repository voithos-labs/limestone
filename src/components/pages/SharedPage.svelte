<script lang="ts">
	import { untrack } from 'svelte';
	import { Bookmark, EllipsisVertical, Search, TextAlignStart, UserPlus, X } from '@lucide/svelte';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import MarkdownHandle from '#lib/models/MarkdownHandle.js';
	import Doc from '#lib/models/Doc.js';
	import View, { listSavedViewJSON, type MemberRow } from '#lib/models/View.svelte.js';
	import { FaceRows, PreviewCache, type Preview } from '#lib/views/FaceRows.svelte.js';
	import { folderId } from '#lib/models/Folder.js';
	import { listSources, onSourceReconciled, sourceName } from '#lib/models/Source.js';
	import { select } from '#lib/services/db.js';
	import {
		cloudStatus,
		type Grant,
		type Share,
		type ShareRoot
	} from '#lib/services/cloudStatus.svelte.js';
	import { adoptShare, describeShareError, leaveShare } from '#lib/services/cloud.js';
	import {
		contextMenu,
		ctxMenu,
		mark,
		palette,
		reportError,
		settingsRequest,
		toasts,
		type CtxEntry,
		type ShareTarget
	} from '#lib/overlays.svelte.js';
	import Avatar from '../ui/Avatar.svelte';
	import ConfirmDialog from '../dialogs/ConfirmDialog.svelte';
	import ShareDialog from '../dialogs/ShareDialog.svelte';
	import NoteCard from '../views/NoteCard.svelte';
	import NoteDialog from '../views/NoteDialog.svelte';

	let { editor, settings }: { editor: EditorState; settings: SettingsState } = $props();

	type Item = { key: string; sourceId: string; share: Share; root: ShareRoot; people: Grant[] };

	type Inside = { total: number; names: string[]; at: number };

	let notes: Record<string, MemberRow> = $state({});
	let previews: Record<string, Preview> = $state({});
	let inside: Record<string, Inside> = $state({});
	let emojis: Record<string, string> = $state({});
	let query = $state('');
	let wide = $state(0);
	let noteDialog: NoteDialog | null = $state(null);
	const ownTab = untrack(() => editor.focusedTab ?? undefined);
	const view = View.create('Shared');
	const rows = new FaceRows(
		() => view,
		() => view.faces[0]
	);
	const previewCache = new PreviewCache();
	let sources: Record<string, string> = $state({});
	let busy: string | null = $state(null);
	let removing: Item | null = $state(null);
	let confirmOpen = $state(false);
	let managing: ShareTarget | null = $state(null);
	let shareOpen = $state(false);

	const newest = (a: Item, b: Item) => b.root.created_at.localeCompare(a.root.created_at);

	const withMe = $derived(
		[...cloudStatus.shares]
			.filter(([, share]) => !share.mine)
			.flatMap(([sourceId, share]) =>
				share.roots.map((root): Item => ({ key: root.id, sourceId, share, root, people: [] }))
			)
			.sort((a, b) => Number(b.share.active) - Number(a.share.active) || newest(a, b))
	);

	const byMe = $derived.by(() => {
		const items = new Map<string, Item>();
		for (const [sourceId, share] of cloudStatus.shares) {
			if (!share.mine) continue;
			for (const g of share.grants) {
				const key = g.document_id ?? g.folder_id!;
				const item = items.get(key) ?? { key, sourceId, share, root: g, people: [] };
				item.people.push(g);
				items.set(key, item);
			}
		}
		return [...items.values()].sort(newest);
	});

	async function loadNames() {
		const items = [...withMe, ...byMe];
		const ids = items.flatMap((i) => i.root.document_id ?? []);
		const folders = withMe.filter((i) => i.root.folder_id);
		const [found, saved, all, contents] = await Promise.all([
			view.getMembers({ ids_in: ids }),
			listSavedViewJSON(),
			listSources(),
			Promise.all(folders.map(async (i) => [i.key, await lookInside(i)] as const))
		]);
		notes = Object.fromEntries(found.map((r) => [r.id, r]));
		sources = Object.fromEntries(all.map((s) => [s.id, sourceName(s)]));
		inside = Object.fromEntries(contents);
		const units = new Map(saved.map((v) => [v.unit?.toLowerCase(), v.emoji ?? '']));
		emojis = Object.fromEntries(
			items.map((i) => [i.key, units.get(folderId(i.sourceId, i.root.path).toLowerCase()) ?? ''])
		);
		previews = await previewCache.fetch(found, all);
	}

	async function lookInside(item: Item): Promise<Inside> {
		const { path } = item.root;
		const found = await select<{ title: string; updated_at: number; total: number }>(
			`SELECT title, updated_at, count(*) OVER () AS total FROM documents
			 WHERE deleted_at IS NULL AND source_id = ?1 AND substr(rel_path, 1, length(?2)) = ?2
			 ORDER BY updated_at DESC LIMIT 3`,
			[item.sourceId, path ? `${path}/` : '']
		);
		return {
			total: found[0]?.total ?? 0,
			names: found.map((r) => r.title),
			at: found[0]?.updated_at ?? 0
		};
	}

	$effect(() => {
		void [withMe, byMe];
		loadNames().catch((e) => console.error('shared names failed', e));
	});

	$effect(() => onSourceReconciled(() => void loadNames().catch(() => {})));

	function nameOf(item: Item): string {
		const { document_id, path } = item.root;
		const leaf = path?.split('/').pop() ?? '';
		if (document_id) return notes[document_id]?.title ?? leaf.replace(/\.md$/i, '');
		return leaf || sources[item.sourceId] || 'Everything';
	}

	const needle = $derived(query.trim().toLowerCase());
	const matches = (item: Item, people: { name: string | null; email: string }[]) =>
		!needle ||
		[nameOf(item), ...people.flatMap((p) => [p.name ?? '', p.email])].some((s) =>
			s.toLowerCase().includes(needle)
		);
	const live = $derived(withMe.filter((i) => i.share.active && matches(i, [i.share.owner])));
	const ended = $derived(withMe.filter((i) => !i.share.active && matches(i, [i.share.owner])));
	const given = $derived(byMe.filter((i) => matches(i, i.people)));
	const nothing = $derived(!withMe.length && !byMe.length);

	const CATS = String.raw` /\_/\    /\_/\
( ^.^ )  ( -.- )
 > ^ <    > ^ <`;

	const GAP = 12;
	const COL_MIN = 260;
	const columns = $derived.by(() => {
		const count = Math.max(1, Math.floor((wide + GAP) / (COL_MIN + GAP)));
		return Array.from({ length: count }, (_, c) => live.filter((_, i) => i % count === c));
	});

	const who = (p: { name: string | null; email: string }) => p.name || p.email;

	function cardOf(item: Item): { row: MemberRow; preview?: Preview; date: number | string } {
		const { document_id, created_at } = item.root;
		const note = document_id ? notes[document_id] : undefined;
		if (note) return { row: note, preview: previews[note.id], date: note.updated_at };
		const held = inside[item.key];
		const more = held ? held.total - held.names.length : 0;
		const text = held ? [...held.names, ...(more > 0 ? [`${more} more`] : [])].join('\n') : '';
		return {
			row: { id: item.key, title: nameOf(item), properties: '{}' } as MemberRow,
			preview: { text, image: '' },
			date: held?.at || created_at
		};
	}

	async function openItem(item: Item, how: boolean | 'side' = false) {
		const { document_id, path } = item.root;
		const name = nameOf(item);
		if (document_id && !notes[document_id]) {
			toasts.push(`${mark('note', name)} is still syncing. Try again in a moment.`, {
				variant: 'info'
			});
			return;
		}
		if (document_id) return openNote(document_id, how);
		try {
			editor.openView(await View.forPlace(folderId(item.sourceId, path), name));
		} catch (e) {
			reportError(e, `${mark('project', name)} couldn't be opened.`);
		}
	}

	function openNote(id: string, how: boolean | 'side' = false) {
		Doc.load(id)
			.then((d) => {
				if (how === 'side' || (!how && editor.peer))
					editor.beside().openDetail(TabState.docContent(d), 'Shared');
				else if (!how && d instanceof MarkdownHandle && !d.deletedAt && noteDialog)
					noteDialog.open(d);
				else editor.openDoc(d);
			})
			.catch((e) => reportError(e, "That note couldn't be opened."));
	}

	function withMeMenu(item: Item): CtxEntry[] {
		return [
			{ label: 'Open', action: () => void openItem(item) },
			{ divider: true },
			{ label: 'Remove', icon: X, danger: true, action: () => askRemove(item) }
		];
	}

	function byMeMenu(item: Item): CtxEntry[] {
		return [
			{ label: 'Open', action: () => void openItem(item) },
			...(item.root.document_id
				? [
						{ label: 'Open in new tab', action: () => void openItem(item, true) },
						{ label: 'Open to the side', action: () => void openItem(item, 'side') }
					]
				: []),
			{ divider: true },
			{ label: 'Manage access', icon: UserPlus, action: () => manage(item) }
		];
	}

	async function adopt(item: Item) {
		if (busy) return;
		busy = item.key;
		const name = nameOf(item);
		const kind = item.root.document_id ? 'note' : 'folder';
		try {
			const target = await adoptShare(item.sourceId, item.root);
			toasts.push(`${mark(kind, name)} is now in ${mark('source', sourceName(target))}.`, {
				variant: 'info'
			});
		} catch (e) {
			console.error('moving a share failed', e);
			toasts.push(`${mark(kind, name)} couldn't be moved. ${describeShareError(e)}`);
		} finally {
			busy = null;
		}
	}

	async function remove() {
		const item = removing;
		if (!item) return;
		try {
			await leaveShare(item.sourceId, item.root);
		} catch (e) {
			console.error('leaving a share failed', e);
			toasts.push(`${mark('note', nameOf(item))} couldn't be removed. ${describeShareError(e)}`);
		}
	}

	function askRemove(item: Item) {
		removing = item;
		confirmOpen = true;
	}

	function share(target: ShareTarget) {
		managing = target;
		shareOpen = true;
	}

	function manage(item: Item) {
		const { path, document_id, folder_id } = item.root;
		share({
			name: nameOf(item),
			sourceId: item.sourceId,
			path,
			docId: document_id ?? undefined,
			folderId: folder_id ?? undefined
		});
	}
</script>

{#snippet icon(item: Item)}
	<span class="icon">
		{#if emojis[item.key]}
			{emojis[item.key]}
		{:else if item.root.document_id}
			<TextAlignStart size={16} strokeWidth={1.75} />
		{:else}
			<Bookmark size={16} strokeWidth={1.75} />
		{/if}
	</span>
{/snippet}

<div class="shared-page">
	<header class="bar">
		<div class="bar-inner">
			<span class="title">Shared</span>
			{#if !nothing}
				<label class="search">
					<Search size={14} strokeWidth={1.75} />
					<input
						class="search-input"
						type="text"
						placeholder="Search shared"
						aria-label="Search shared"
						bind:value={query}
						onkeydown={(e) => {
							if (e.key !== 'Escape') return;
							if (query) query = '';
							else e.currentTarget.blur();
						}}
					/>
				</label>
			{/if}
			{#if cloudStatus.signedIn}
				<button class="pill" type="button" onclick={() => palette.showShare(share)}>
					<UserPlus size={14} strokeWidth={1.75} />
					Share
				</button>
			{/if}
		</div>
	</header>

	<div class="scroll">
		<div class="inner" bind:clientWidth={wide}>
			{#if nothing}
				<div class="empty">
					<pre aria-hidden="true">{CATS}</pre>
					{#if cloudStatus.signedIn}
						<p class="empty-title">Nothing shared yet</p>
						<p>Notes and projects people share with you land here</p>
					{:else}
						<p class="empty-title">Share notes with people</p>
						<p>It goes through your Limestone account</p>
						<button class="pill" type="button" onclick={() => settingsRequest.open('account')}>
							Sign in
						</button>
					{/if}
				</div>
			{:else if !live.length && !ended.length && !given.length}
				<p class="none">No matches</p>
			{/if}

			{#if live.length || ended.length}
				<div class="label">With you</div>
			{/if}
			{#if live.length}
				<div class="columns" role="list" data-arrows=".card[data-id]">
					{#each columns as column, c (c)}
						<div class="column">
							{#each column as item (item.key)}
								{@const card = cardOf(item)}
								{@const owner = item.share.owner}
								<div use:ctxMenu={() => withMeMenu(item)}>
									<NoteCard
										{...card}
										{rows}
										quiet
										tagged={false}
										body="flow"
										project={item.root.document_id ? null : { emoji: emojis[item.key] }}
										person={{ seed: owner.id ?? owner.email, name: who(owner) }}
										chip={item.root.role === 'viewer' ? 'View only' : ''}
										onOpen={(_, how) => openItem(item, how)}
									/>
								</div>
							{/each}
						</div>
					{/each}
				</div>
			{/if}
			{#each ended as item (item.key)}
				<div class="row ended" use:ctxMenu={() => withMeMenu(item)}>
					<button class="main focus-line" type="button" onclick={() => openItem(item)}>
						{@render icon(item)}
						<span class="text">
							<span class="name">{nameOf(item)}</span>
							<span class="sub">{who(item.share.owner)} stopped sharing this</span>
						</span>
					</button>
					<button class="keep" type="button" disabled={busy !== null} onclick={() => adopt(item)}>
						{busy === item.key ? 'Saving…' : 'Keep a copy'}
					</button>
					<button
						class="more"
						type="button"
						aria-label="More"
						title="More"
						onclick={(e) => {
							const at = e.currentTarget.getBoundingClientRect();
							contextMenu.show(at.left, at.bottom + 4, () => withMeMenu(item));
						}}
					>
						<EllipsisVertical size={15} strokeWidth={1.75} />
					</button>
				</div>
			{/each}

			{#if given.length}
				<div class="label by">By you</div>
				{#each given as item (item.key)}
					<div class="row" use:ctxMenu={() => byMeMenu(item)}>
						<button class="main focus-line" type="button" onclick={() => openItem(item)}>
							{@render icon(item)}
							<span class="name">{nameOf(item)}</span>
						</button>
						<button class="faces" type="button" title="Manage access" onclick={() => manage(item)}>
							<span class="count">
								{item.people.length === 1 ? who(item.people[0]) : `${item.people.length} people`}
							</span>
							{#each item.people.slice(0, 3) as g (g.id)}
								<span class="face">
									<Avatar seed={g.user_id ?? g.email} name={who(g)} size={20} />
								</span>
							{/each}
						</button>
					</div>
				{/each}
			{/if}
		</div>
	</div>

	<NoteDialog
		bind:this={noteDialog}
		tab={ownTab}
		{editor}
		{settings}
		onOpen={openNote}
		onChanged={() => void loadNames().catch(() => {})}
	/>
</div>

<ConfirmDialog
	bind:open={confirmOpen}
	title={removing ? `Remove ${nameOf(removing)}?` : ''}
	body={removing?.share.active
		? 'You lose access to it. The owner can share it with you again.'
		: 'This deletes the copy kept on this device.'}
	action="Remove"
	danger
	onConfirm={remove}
/>

{#if managing}
	<ShareDialog bind:open={shareOpen} {...managing} />
{/if}

<style>
	.shared-page {
		position: relative;
		display: flex;
		flex-direction: column;
		height: 100%;
		overflow: hidden;
		font-family: var(--font-ui);
		color: var(--color-text-primary);
	}

	.bar {
		flex-shrink: 0;
		box-sizing: border-box;
		height: 55px;
		border-bottom: 1px solid var(--color-bg);
	}

	.bar-inner {
		display: flex;
		align-items: center;
		gap: 9px;
		width: min(var(--page-max-width) - 48px, 100% - 48px);
		height: 100%;
		margin: 0 auto;
	}

	.title {
		margin-right: auto;
		font-size: 15px;
		font-weight: 600;
	}

	.search {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		flex: 0 1 220px;
		min-width: 100px;
		height: 30px;
		padding: 0 13px;
		border-radius: 999px;
		background: var(--chip-bg);
		font-size: 13px;
		color: var(--color-ui-muted);
		cursor: text;
		transition: background-color 120ms ease;
	}

	.search:hover,
	.search:focus-within {
		background: var(--chip-bg-hover);
	}

	.search :global(svg) {
		flex-shrink: 0;
	}

	.search-input {
		flex: 1;
		min-width: 0;
		padding: 0;
		border: 0;
		outline: none;
		background: transparent;
		font: inherit;
		color: var(--color-text-primary);
	}

	.search-input::placeholder {
		color: var(--color-ui-muted);
	}

	.pill {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		flex-shrink: 0;
		height: 30px;
		padding: 0 13px;
		border: 0;
		border-radius: 999px;
		background: var(--chip-bg);
		font-family: var(--font-ui);
		font-size: 13px;
		color: var(--color-text-primary);
		cursor: pointer;
		transition: background-color 120ms ease;
	}

	.pill:hover {
		background: var(--chip-bg-hover);
	}

	.scroll {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		scrollbar-width: none;
	}

	.inner {
		width: min(var(--page-max-width) - 48px, 100% - 48px);
		margin: 0 auto;
		padding: 28px 0 72px;
	}

	.label {
		margin-bottom: 10px;
		font-size: 12px;
		line-height: 18px;
		color: var(--color-ui-muted);
	}

	.label.by:not(:first-child) {
		margin-top: 30px;
	}

	.columns {
		display: flex;
		align-items: flex-start;
		gap: 12px;
	}

	.column {
		display: flex;
		flex: 1 1 0;
		flex-direction: column;
		gap: 12px;
		min-width: 0;
	}

	.columns + .ended {
		margin-top: 14px;
	}

	.row {
		display: flex;
		align-items: center;
		gap: 4px;
		margin: 0 -14px;
		padding-right: 8px;
		border-radius: 10px;
		transition: background-color 120ms ease;
	}

	.row:hover {
		background: var(--chip-bg);
	}

	.main {
		display: flex;
		align-items: center;
		gap: 12px;
		flex: 1;
		min-width: 0;
		min-height: 46px;
		padding: 0 6px 0 14px;
		border: 0;
		background: none;
		font-family: var(--font-ui);
		font-size: 15px;
		line-height: 20px;
		color: var(--color-text-primary);
		text-align: left;
		cursor: pointer;
	}

	.ended .main {
		min-height: 58px;
		opacity: 0.6;
	}

	.icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 18px;
		color: var(--color-ui-muted);
	}

	.text {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.name,
	.sub {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.sub {
		font-size: 12px;
		line-height: 17px;
	}

	.keep {
		flex-shrink: 0;
		height: 28px;
		padding: 0 12px;
		border: 0;
		border-radius: 999px;
		background: var(--chip-bg-hover);
		font-family: var(--font-ui);
		font-size: 12.5px;
		color: var(--color-text-primary);
		cursor: pointer;
	}

	.keep:disabled {
		opacity: 0.6;
		cursor: default;
	}

	.more,
	.faces {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		height: 30px;
		padding: 0 6px;
		border: 0;
		border-radius: 8px;
		background: none;
		font-family: var(--font-ui);
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.more:hover,
	.faces:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.count {
		max-width: 180px;
		margin-right: 9px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12.5px;
	}

	.face {
		display: inline-flex;
	}

	.face + .face {
		margin-left: 3px;
	}

	.none {
		margin: 0;
		font-size: 13px;
		color: var(--color-ui-muted);
	}

	.empty {
		display: flex;
		flex-direction: column;
		align-items: center;
		padding-top: 90px;
		font-size: 13px;
		line-height: 20px;
		color: var(--color-ui-muted);
	}

	.empty pre {
		margin: 0 0 16px;
		font-family: var(--font-mono);
		font-size: 12px;
		line-height: 14px;
		user-select: none;
	}

	.empty p {
		margin: 0;
	}

	.empty .empty-title {
		margin-bottom: 3px;
		font-size: 16px;
		line-height: 24px;
		color: var(--color-text-primary);
	}

	.empty .pill {
		margin-top: 16px;
	}
</style>
