<script lang="ts">
	import { Bookmark, TextAlignStart, Users } from '@lucide/svelte';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import Doc from '#lib/models/Doc.js';
	import View from '#lib/models/View.svelte.js';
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
	import { mark, reportError, settingsRequest, toasts } from '#lib/overlays.svelte.js';
	import Avatar from '../ui/Avatar.svelte';
	import ConfirmDialog from '../dialogs/ConfirmDialog.svelte';
	import ShareDialog from '../dialogs/ShareDialog.svelte';

	let { editor }: { editor: EditorState } = $props();

	type Item = { key: string; sourceId: string; share: Share; root: ShareRoot; people: Grant[] };

	let titles: Record<string, string> = $state({});
	let sources: Record<string, string> = $state({});
	let busy: string | null = $state(null);
	let removing: Item | null = $state(null);
	let confirmOpen = $state(false);
	let managing: Item | null = $state(null);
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
		const ids = [...withMe, ...byMe].flatMap((i) => i.root.document_id ?? []);
		const rows = await select<{ id: string; title: string }>(
			`SELECT id, title FROM documents
			 WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?1))`,
			[JSON.stringify(ids)]
		);
		titles = Object.fromEntries(rows.map((r) => [r.id, r.title]));
		sources = Object.fromEntries((await listSources()).map((s) => [s.id, sourceName(s)]));
	}

	$effect(() => {
		void [withMe, byMe];
		loadNames().catch((e) => console.error('shared names failed', e));
	});

	$effect(() => onSourceReconciled(() => void loadNames().catch(() => {})));

	function nameOf(item: Item): string {
		const { document_id, path } = item.root;
		const leaf = path?.split('/').pop() ?? '';
		if (document_id) return titles[document_id] ?? leaf.replace(/\.md$/i, '');
		return leaf || sources[item.sourceId] || 'Everything';
	}

	async function openItem(item: Item) {
		const { document_id, path } = item.root;
		const name = nameOf(item);
		if (document_id && !titles[document_id]) {
			toasts.push(`${mark('note', name)} is still syncing. Try again in a moment.`, {
				variant: 'info'
			});
			return;
		}
		try {
			if (document_id) editor.openDoc(await Doc.load(document_id));
			else editor.openView(await View.forPlace(folderId(item.sourceId, path), name));
		} catch (e) {
			reportError(e, `${mark(document_id ? 'note' : 'project', name)} couldn't be opened.`);
		}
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

	function manage(item: Item) {
		managing = item;
		shareOpen = true;
	}
</script>

{#snippet icon(item: Item)}
	{#if item.root.document_id}
		<TextAlignStart size={14} strokeWidth={1.75} />
	{:else}
		<Bookmark size={14} strokeWidth={1.75} />
	{/if}
{/snippet}

<div class="shared">
	<div class="inner">
		<h1 class="head">Shared</h1>

		{#if withMe.length}
			<div class="sec"><span class="sec-label">With you</span><span class="rule"></span></div>
			{#each withMe as item (item.key)}
				{@const owner = item.share.owner}
				{@const active = item.share.active}
				<div class="row" class:ended={!active}>
					<button class="main" type="button" onclick={() => openItem(item)}>
						{@render icon(item)}
						<span class="name">{nameOf(item)}</span>
						<span class="from" title={owner.email}>
							<Avatar seed={owner.id ?? owner.email} name={owner.name || owner.email} size={18} />
							<span class="from-name">{owner.name || owner.email}</span>
							<span class="role">
								· {!active
									? 'No longer shared'
									: item.root.role === 'viewer'
										? 'View only'
										: 'Can edit'}
							</span>
						</span>
					</button>
					<span class="side">
						{#if !active}
							<button
								class="act"
								type="button"
								disabled={busy !== null}
								onclick={() => adopt(item)}
							>
								{busy === item.key ? 'Moving…' : 'Move to your notes'}
							</button>
						{/if}
						<button class="act quiet" type="button" onclick={() => askRemove(item)}>Remove</button>
					</span>
				</div>
			{/each}
		{/if}

		{#if byMe.length}
			<div class="sec"><span class="sec-label">By you</span><span class="rule"></span></div>
			{#each byMe as item (item.key)}
				<div class="row">
					<button class="main" type="button" onclick={() => openItem(item)}>
						{@render icon(item)}
						<span class="name">{nameOf(item)}</span>
					</button>
					<button
						class="side faces"
						type="button"
						title="Manage access"
						onclick={() => manage(item)}
					>
						{#each item.people.slice(0, 3) as g (g.id)}
							<span class="face">
								<Avatar seed={g.user_id ?? g.email} name={g.name || g.email} size={20} />
							</span>
						{/each}
						<span class="state">
							{item.people.length === 1
								? item.people[0].name || item.people[0].email
								: `${item.people.length} people`}
						</span>
					</button>
				</div>
			{/each}
		{/if}

		{#if !withMe.length && !byMe.length}
			<div class="empty">
				<Users size={18} strokeWidth={1.5} />
				{#if cloudStatus.signedIn}
					<p>Notes and projects that others share with you show up here.</p>
					<p>To share your own, open one and pick Share from its menu.</p>
				{:else}
					<p>Sign in to share notes and projects with other people.</p>
					<button class="act" type="button" onclick={() => settingsRequest.open('account')}>
						Sign in
					</button>
				{/if}
			</div>
		{/if}
	</div>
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
	<ShareDialog
		bind:open={shareOpen}
		name={nameOf(managing)}
		sourceId={managing.sourceId}
		path={managing.root.path}
		docId={managing.root.document_id ?? undefined}
		folderId={managing.root.folder_id ?? undefined}
	/>
{/if}

<style>
	.shared {
		height: 100%;
		overflow-y: auto;
		scrollbar-width: none;
		font-family: var(--font-ui);
		color: var(--color-text-primary);
	}

	.shared::-webkit-scrollbar {
		display: none;
	}

	.inner {
		max-width: 720px;
		margin: 0 auto;
		padding: 56px 24px 48px;
	}

	.head {
		margin: 0;
		font-size: 22px;
		font-weight: 650;
		letter-spacing: -0.015em;
	}

	.sec {
		display: flex;
		align-items: center;
		height: 28px;
		margin: 22px 0 4px;
	}

	.sec-label {
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--color-ui-muted);
	}

	.rule {
		flex: 1;
		height: 1px;
		margin-left: 10px;
		background: var(--chip-divider);
	}

	.row {
		display: flex;
		align-items: center;
		height: 40px;
		margin: 0 -10px;
		padding-right: 8px;
		border-radius: 8px;
		transition: background-color 80ms ease;
	}

	.row:hover {
		background: var(--row-hover-bg, rgba(127, 127, 127, 0.06));
	}

	.main {
		display: flex;
		align-items: center;
		flex: 1;
		gap: 10px;
		min-width: 0;
		height: 100%;
		padding: 0 10px;
		border: none;
		background: transparent;
		font: inherit;
		font-size: 13px;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}

	.main :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.name,
	.from-name {
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.from {
		display: inline-flex;
		align-items: center;
		flex-shrink: 1;
		gap: 6px;
		min-width: 18px;
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.role {
		flex-shrink: 0;
		white-space: nowrap;
	}

	.row.ended .name,
	.row.ended .from {
		opacity: 0.55;
	}

	.side {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		gap: 4px;
	}

	.state {
		padding: 0 6px;
		font-size: 12px;
		color: var(--color-ui-muted);
		white-space: nowrap;
	}

	.act {
		height: 26px;
		padding: 0 10px;
		border: none;
		border-radius: 6px;
		background: var(--chip-bg);
		color: var(--color-text-secondary);
		font-family: var(--font-ui);
		font-size: 12px;
		white-space: nowrap;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.act:hover:not(:disabled) {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.act:disabled {
		opacity: 0.5;
		cursor: default;
	}

	.act.quiet {
		background: transparent;
		color: var(--color-ui-muted);
		opacity: 0;
	}

	.act.quiet:hover {
		background: var(--chip-bg);
	}

	.row:hover .act.quiet,
	.act.quiet:focus-visible,
	.row.ended .act.quiet {
		opacity: 1;
	}

	.faces {
		gap: 0;
		height: 28px;
		padding: 0 2px 0 6px;
		border: none;
		border-radius: 6px;
		background: transparent;
		font: inherit;
		cursor: pointer;
	}

	.faces:hover {
		background: var(--chip-bg);
	}

	.face {
		display: inline-flex;
		border-radius: 5px;
		background: var(--color-surface);
	}

	.face + .face {
		margin-left: -5px;
	}

	.empty {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 6px;
		margin-top: 24px;
		font-size: 13px;
		color: var(--color-ui-muted);
	}

	.empty p {
		margin: 0;
	}

	.empty .act {
		margin-top: 6px;
	}
</style>
