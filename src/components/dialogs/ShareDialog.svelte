<script lang="ts">
	import { modal } from '#lib/focus.js';
	import { untrack } from 'svelte';
	import { ChevronDown, X } from '@lucide/svelte';
	import { clickAway, settingsRequest, type MenuEntry } from '#lib/overlays.svelte.js';
	import {
		cloudStatus,
		type Grant,
		type Person,
		type Role
	} from '#lib/services/cloudStatus.svelte.js';
	import {
		contacts,
		describeShareError,
		enableCloudSync,
		refreshShare,
		setEditorsShare,
		shareWith,
		unshare
	} from '#lib/services/cloud.js';
	import Avatar from '../ui/Avatar.svelte';
	import Menu from '../ui/Menu.svelte';
	import Toggle from '../ui/Toggle.svelte';

	let {
		open = $bindable(false),
		name,
		sourceId,
		path,
		docId,
		folderId
	}: {
		open: boolean;
		name: string;
		sourceId: string;
		path: string;
		docId?: string;
		folderId?: string;
	} = $props();

	const ROLE: Record<Role, string> = { editor: 'Can edit', viewer: 'Can view' };
	const EMAIL = /^[^\s@]+@[^\s@]+$/;
	const MAX_SUGGESTIONS = 5;

	let draft = $state('');
	let role: Role = $state('editor');
	let busy = $state(false);
	let error = $state('');
	let notice = $state('');
	let copied = $state(false);
	let known: Person[] = $state([]);
	let picked = $state(-1);
	let typing = $state(false);
	let inputEl: HTMLInputElement | null = $state(null);

	let menuOpen = $state(false);
	let menuAnchor: HTMLElement | null = $state(null);
	let menuFor: Grant | null = $state(null);

	const synced = $derived(cloudStatus.synced.has(sourceId));
	const share = $derived(cloudStatus.shares.get(sourceId));
	const mine = $derived(!cloudStatus.guest(sourceId));
	const scope = $derived(docId ? path : `${path}/`);
	const people = $derived(cloudStatus.people(sourceId, scope, docId));
	const canShare = $derived(
		mine ||
			(cloudStatus.access(sourceId, scope, docId) === 'editor' && (share?.editors_share ?? false))
	);
	const direct = (g: Grant) => (docId ? g.document_id === docId : g.folder_id === folderId);
	const email = $derived(draft.trim().toLowerCase());
	const suggestions = $derived.by(() => {
		const on = new Set(people.filter(direct).map((g) => g.email.toLowerCase()));
		return known
			.filter((p) => !on.has(p.email.toLowerCase()) && p.id !== share?.owner.id)
			.filter((p) => `${p.name ?? ''} ${p.email}`.toLowerCase().includes(email))
			.slice(0, MAX_SUGGESTIONS);
	});
	const suggesting = $derived(typing && suggestions.length > 0 && suggestions[0].email !== email);

	const roleItems = $derived.by((): MenuEntry[] => {
		const items: MenuEntry[] = [
			{ value: 'editor', label: ROLE.editor },
			{ value: 'viewer', label: ROLE.viewer }
		];
		if (menuFor)
			items.push({ kind: 'divider' }, { value: 'remove', label: 'Remove', icon: X, danger: true });
		return items;
	});

	$effect(() => {
		if (!open) return;
		untrack(() => {
			draft = '';
			role = 'editor';
			error = '';
			notice = '';
			copied = false;
			busy = false;
			typing = false;
			menuOpen = false;
			if (!cloudStatus.signedIn || !synced) return;
			contacts()
				.then((c) => (known = c))
				.catch(() => {});
			refreshShare(sourceId).catch(() => {});
		});
	});

	function focus(node: HTMLElement) {
		node.focus();
	}

	async function run(job: () => Promise<void>): Promise<boolean> {
		if (busy) return false;
		busy = true;
		error = '';
		notice = '';
		try {
			await job();
			return true;
		} catch (e) {
			console.error('sharing failed', e);
			error = describeShareError(e);
			return false;
		} finally {
			busy = false;
		}
	}

	const target = () => (docId ? { document_id: docId } : { folder_id: folderId! });

	async function copyLink() {
		const what = docId ? `note/${docId}` : `project/${folderId}`;
		try {
			await navigator.clipboard.writeText(`https://limestone.app/open#${what}`);
			copied = true;
			setTimeout(() => (copied = false), 1500);
		} catch (e) {
			console.error('copying a link failed', e);
			error = "The link couldn't be copied.";
		}
	}

	async function invite() {
		const to = email;
		if (!EMAIL.test(to)) return;
		typing = false;
		if (!(await run(() => shareWith(sourceId, target(), to, role)))) return;
		draft = '';
		inputEl?.focus();
		const added = people.find((g) => direct(g) && g.email.toLowerCase() === to);
		if (added && !added.user_id)
			notice = `${to} has no account yet. If they sign up, this item will be shared.`;
	}

	function choose(p: Person) {
		draft = p.email;
		typing = false;
		picked = -1;
		inputEl?.focus();
	}

	function openRoles(e: MouseEvent, grant: Grant | null) {
		menuFor = grant;
		menuAnchor = e.currentTarget as HTMLElement;
		menuOpen = true;
	}

	function onRole(value: string) {
		menuOpen = false;
		const grant = menuFor;
		if (!grant) role = value as Role;
		else if (value === 'remove') void run(() => unshare(sourceId, grant.id));
		else if (value !== grant.role)
			void run(() => shareWith(sourceId, target(), grant.email, value as Role));
	}

	function onInputKey(e: KeyboardEvent) {
		if (e.key === 'ArrowDown' && suggestions.length) {
			e.preventDefault();
			typing = true;
			picked = (picked + 1) % suggestions.length;
		} else if (e.key === 'ArrowUp' && suggesting) {
			e.preventDefault();
			picked = (picked <= 0 ? suggestions.length : picked) - 1;
		} else if (e.key === 'Enter') {
			e.preventDefault();
			if (suggesting && picked >= 0) choose(suggestions[picked]);
			else void invite();
		} else if (e.key === 'Escape' && suggesting) {
			e.stopPropagation();
			typing = false;
		}
	}

	function onKey(e: KeyboardEvent) {
		if (e.key !== 'Escape' || menuOpen) return;
		e.stopPropagation();
		open = false;
	}
</script>

{#snippet person(seed: string, title: string, sub: string, you: boolean)}
	<Avatar {seed} name={title} size={28} />
	<span class="who">
		<span class="who-name">
			{title}{#if you}<span class="you">(you)</span>{/if}
		</span>
		{#if sub}<span class="who-sub">{sub}</span>{/if}
	</span>
{/snippet}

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
			aria-label="Share {name}"
			tabindex="-1"
		>
			<h3 class="title">{canShare ? 'Share' : 'Who can see'} {name}</h3>

			{#if !cloudStatus.signedIn}
				<p class="note">Sharing goes through your Limestone account.</p>
				<div class="actions">
					<button class="btn" type="button" onclick={() => (open = false)}>Cancel</button>
					<button
						class="btn primary"
						type="button"
						use:focus
						onclick={() => {
							open = false;
							settingsRequest.open('account');
						}}
					>
						Sign in
					</button>
				</div>
			{:else if !synced && mine}
				<p class="note" class:error={!!error}>
					{error || 'This source is only on this device. Sync it to share from it.'}
				</p>
				<div class="actions">
					<button class="btn" type="button" onclick={() => (open = false)}>Cancel</button>
					<button
						class="btn primary"
						type="button"
						use:focus
						disabled={busy}
						onclick={() => run(() => enableCloudSync(sourceId))}
					>
						Turn on sync
					</button>
				</div>
			{:else}
				{#if canShare}
					<div class="invite">
						<div class="field">
							<input
								type="email"
								placeholder="Email address"
								autocomplete="off"
								spellcheck="false"
								bind:this={inputEl}
								bind:value={draft}
								oninput={(e) => {
									typing = !!e.currentTarget.value.trim();
									picked = -1;
									error = '';
								}}
								onfocus={() => (typing = !!email)}
								onblur={() => (typing = false)}
								onkeydown={onInputKey}
								use:focus
							/>
							<button class="role" type="button" onclick={(e) => openRoles(e, null)}>
								{ROLE[role]}<ChevronDown size={12} strokeWidth={2} />
							</button>
						</div>
						<button
							class="btn primary"
							type="button"
							disabled={busy || !EMAIL.test(email)}
							onclick={invite}
						>
							Share
						</button>
						{#if suggesting}
							<div class="suggestions">
								{#each suggestions as p, i (p.email)}
									<button
										class="suggestion"
										class:active={i === picked}
										type="button"
										tabindex="-1"
										onpointerdown={(e) => {
											e.preventDefault();
											choose(p);
										}}
									>
										{@render person(
											p.id ?? p.email,
											p.name || p.email,
											p.name ? p.email : '',
											false
										)}
									</button>
								{/each}
							</div>
						{/if}
					</div>
				{/if}

				{#if error || notice}
					<p class="note" class:error={!!error}>{error || notice}</p>
				{/if}

				<div class="people">
					{#if share}
						{@const { owner } = share}
						<div class="person">
							{@render person(
								owner.id ?? owner.email,
								owner.name || owner.email,
								owner.name ? owner.email : '',
								owner.id === cloudStatus.me
							)}
							<span class="fixed">Owner</span>
						</div>
					{/if}
					{#each people as g (g.id)}
						{@const through = direct(g) ? '' : `Through ${g.path.split('/').pop() || 'the source'}`}
						<div class="person">
							{@render person(
								g.user_id ?? g.email,
								g.name || g.email,
								through || (g.user_id ? (g.name ? g.email : '') : 'Invited'),
								g.user_id === cloudStatus.me
							)}
							{#if canShare && !through}
								<button class="role" type="button" disabled={busy} onclick={(e) => openRoles(e, g)}>
									{ROLE[g.role]}<ChevronDown size={12} strokeWidth={2} />
								</button>
							{:else}
								<span class="fixed">{ROLE[g.role]}</span>
							{/if}
						</div>
					{/each}
					{#if !people.length}
						<p class="note alone">
							{docId
								? 'Only you can see this note.'
								: 'Only you can see this project. Sharing it includes every note inside.'}
						</p>
					{/if}
				</div>

				<div class="foot">
					{#if mine && people.length && share}
						<label class="switch" title="Applies to everything you share from this source">
							<Toggle
								bind:checked={
									() => share.editors_share, (v) => void run(() => setEditorsShare(sourceId, v))
								}
							/>
							Editors can share with others
						</label>
					{:else}
						<span class="hint">{canShare ? 'People you add can see past versions too.' : ''}</span>
					{/if}
					<div class="actions">
						<button
							class="btn"
							type="button"
							title="Only people you share with can open it"
							onclick={copyLink}
						>
							{copied ? 'Copied' : 'Copy link'}
						</button>
						<button class="btn" type="button" onclick={() => (open = false)}>Done</button>
					</div>
				</div>
			{/if}

			<Menu
				bind:open={menuOpen}
				anchor={menuAnchor}
				items={roleItems}
				selected={menuFor?.role ?? role}
				onSelect={onRole}
				minWidth={130}
			/>
		</div>
	</div>
{/if}

<style>
	.dialog {
		--w: min(440px, 100vw - 32px);
		padding: 20px;
	}

	.title {
		margin: 0 0 16px;
		overflow: hidden;
		font-size: 15px;
		font-weight: 600;
		letter-spacing: -0.01em;
		white-space: nowrap;
		text-overflow: ellipsis;
		color: var(--color-text-primary);
	}

	.invite {
		position: relative;
		display: flex;
		gap: 8px;
		margin-bottom: 14px;
	}

	.field {
		display: flex;
		align-items: center;
		flex: 1;
		min-width: 0;
		height: 32px;
		padding-right: 4px;
		border-radius: 8px;
		background: var(--chip-bg);
		transition: background-color 120ms ease;
	}

	.field:hover,
	.field:focus-within {
		background: var(--chip-bg-hover);
	}

	.field input {
		flex: 1;
		min-width: 0;
		height: 100%;
		padding: 0 10px;
		border: 0;
		outline: none;
		background: transparent;
		color: var(--color-text-primary);
		font-family: var(--font-ui);
		font-size: 13px;
	}

	.field input::placeholder {
		color: var(--color-ui-dulled);
	}

	.role {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		gap: 4px;
		height: 24px;
		padding: 0 6px 0 8px;
		border: none;
		border-radius: 5px;
		background: transparent;
		color: var(--color-ui-muted);
		font-family: var(--font-ui);
		font-size: 12px;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.role:hover:not(:disabled) {
		background: var(--chip-bg);
		color: var(--color-text-primary);
	}

	.suggestions {
		position: absolute;
		top: 36px;
		left: 0;
		right: 0;
		z-index: 1;
		padding: 4px;
		border: 1px solid var(--color-border);
		border-radius: 8px;
		background: var(--color-bg);
		box-shadow: var(--menu-shadow);
	}

	.suggestion {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		padding: 5px 8px;
		border: none;
		border-radius: 5px;
		background: transparent;
		font: inherit;
		text-align: left;
		color: inherit;
		cursor: pointer;
	}

	.suggestion:hover,
	.suggestion.active {
		background: var(--menu-item-hover);
	}

	.people {
		max-height: min(300px, 40vh);
		margin: 0 -8px;
		padding: 0 8px;
		overflow-y: auto;
		scrollbar-width: thin;
		scrollbar-color: var(--menu-scrollbar-thumb) transparent;
	}

	.person {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 42px;
	}

	.who {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
		line-height: 1.35;
	}

	.who-name,
	.who-sub {
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.who-name {
		font-size: 13px;
		color: var(--color-text-primary);
	}

	.you {
		margin-left: 5px;
		color: var(--color-ui-muted);
	}

	.who-sub {
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.fixed {
		flex-shrink: 0;
		padding: 0 8px;
		font-size: 12px;
		color: var(--color-ui-dulled);
	}

	.note {
		margin: 0 0 14px;
		font-size: 12px;
		line-height: 1.4;
		color: var(--color-ui-muted);
		overflow-wrap: anywhere;
	}

	.note.alone {
		margin: 4px 0;
	}

	.note.error {
		color: var(--error-fg);
	}

	.foot {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		margin-top: 14px;
	}

	.hint,
	.switch {
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.switch {
		display: inline-flex;
		align-items: center;
		gap: 9px;
		cursor: pointer;
	}

	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}

	.btn {
		flex-shrink: 0;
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
