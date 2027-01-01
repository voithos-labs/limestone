<script lang="ts">
	import { ArrowUpRight, Bell, Check, Columns2 } from '@lucide/svelte';
	import { onMount, tick } from 'svelte';
	import type Session from '#lib/models/Session.svelte.js';
	import { contextMenu, ctxMenu, mark, reportError, type CtxEntry } from '#lib/overlays.svelte.js';
	import { returnFocus } from '#lib/focus.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import { openLink } from '#lib/services/links.js';
	import {
		describe,
		linkTo,
		notifications,
		type Notification
	} from '#lib/services/notifications.svelte.js';
	import { openHow } from '#lib/views/FaceRows.svelte.js';
	import { formatDateFriendly } from '#lib/views/dateFormat.js';
	import NoticeRow from '../ui/NoticeRow.svelte';
	import ScrollThumb from '../ui/ScrollThumb.svelte';

	let { session }: { session: Session } = $props();

	const NEAR_END = 120;

	let bellEl: HTMLButtonElement | null = $state(null);
	let panelEl: HTMLDivElement | null = $state(null);
	let listEl: HTMLDivElement | null = $state(null);
	let pos = $state({ top: 0, right: 0 });

	const rows = $derived([...notifications.entries, ...notifications.older]);
	const label = $derived(
		notifications.unread ? `Notifications, ${notifications.unread} unread` : 'Notifications'
	);

	function shortAgo(at: string): string {
		const min = Math.floor((Date.now() - new Date(at).getTime()) / 60_000);
		if (min < 1) return 'now';
		if (min < 60) return `${min}m`;
		if (min < 1440) return `${Math.floor(min / 60)}h`;
		if (min < 10_080) return `${Math.floor(min / 1440)}d`;
		return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}

	function position() {
		if (!bellEl) return;
		const r = bellEl.getBoundingClientRect();
		pos = { top: Math.round(r.bottom + 4), right: Math.round(window.innerWidth - r.right) };
	}

	function onPointerDown(e: PointerEvent) {
		const at = e.target as Node;
		if (panelEl?.contains(at) || bellEl?.contains(at)) return;
		if ((at as Element).closest?.('.ctx-menu')) return;
		notifications.open = false;
	}

	function onKey(e: KeyboardEvent) {
		if (e.defaultPrevented || contextMenu.open) return;
		if (e.key === 'Escape') {
			notifications.open = false;
			e.preventDefault();
			return;
		}
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		const items = [...(panelEl?.querySelectorAll<HTMLElement>('.row') ?? [])];
		if (!items.length) return;
		const at = items.indexOf(document.activeElement as HTMLElement);
		const next = e.key === 'ArrowDown' ? at + 1 : Math.max(0, at - 1);
		items[Math.min(next, items.length - 1)].focus();
		e.preventDefault();
	}

	$effect(() => {
		if (!notifications.open) return;
		position();
		void tick().then(() => panelEl?.focus({ preventScroll: true }));
		window.addEventListener('resize', position);
		document.addEventListener('pointerdown', onPointerDown);
		document.addEventListener('keydown', onKey);
		return () => {
			window.removeEventListener('resize', position);
			document.removeEventListener('pointerdown', onPointerDown);
			document.removeEventListener('keydown', onKey);
		};
	});

	onMount(() => {
		notifications.openNote = openRow;
		return () => {
			notifications.openNote = null;
			notifications.open = false;
		};
	});

	function onScroll(e: Event) {
		const el = e.currentTarget as HTMLElement;
		if (el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END) {
			void notifications.loadOlder();
		}
	}

	function openRow(n: Notification, side = false) {
		notifications.read(n);
		const link = linkTo(n);
		if (!link) return;
		notifications.open = false;
		openLink(session, link, side).catch((e) =>
			reportError(e, `${mark(n.document_id ? 'note' : 'project', n.title)} couldn't be opened.`)
		);
	}

	function rowMenu(n: Notification): CtxEntry[] {
		const open: CtxEntry[] = linkTo(n)
			? [{ label: 'Open', icon: ArrowUpRight, action: () => openRow(n) }]
			: [];
		if (open.length && n.document_id) {
			open.push({ label: 'Open to the side', icon: Columns2, action: () => openRow(n, true) });
		}
		const read: CtxEntry = {
			label: 'Mark as read',
			icon: Check,
			action: () => notifications.read(n),
			disabled: !!n.read_at
		};
		return [...open, read];
	}
</script>

{#if cloudStatus.signedIn || rows.length}
	<button
		class="bell"
		class:on={notifications.open}
		bind:this={bellEl}
		type="button"
		title={label}
		aria-label={label}
		aria-haspopup="dialog"
		aria-expanded={notifications.open}
		tabindex="-1"
		onclick={() => (notifications.open = !notifications.open)}
	>
		<Bell size={14} />
		{#if notifications.unread}<span class="dot"></span>{/if}
	</button>
	{#if notifications.open}
		<div
			class="panel"
			bind:this={panelEl}
			style:top="{pos.top}px"
			style:right="{pos.right}px"
			use:returnFocus
			onmousedown={(e) => e.stopPropagation()}
			role="dialog"
			aria-label="Notifications"
			tabindex="-1"
		>
			<div class="head">
				<span>Notifications</span>
				{#if notifications.unread}
					<button class="all" type="button" onclick={() => notifications.readAll()}>
						Mark all read
					</button>
				{/if}
			</div>
			<div class="body">
				<div class="list" bind:this={listEl} onscroll={onScroll}>
					{#each rows as n (n.id)}
						<button
							class="row"
							class:gone={!linkTo(n)}
							type="button"
							use:ctxMenu={() => rowMenu(n)}
							title="{linkTo(n) ? n.title : 'You can no longer open this'}\n{formatDateFriendly(
								n.at
							)}"
							onclick={(e) => openRow(n, openHow(e) === 'side')}
						>
							<NoticeRow
								person={n.actor}
								title={n.title || 'Untitled'}
								detail="{describe(n)} · {shortAgo(n.at)}"
								quiet={!!n.read_at}
							>
								{#snippet action()}
									{#if linkTo(n)}<span class="notice-action">Open</span>{/if}
								{/snippet}
							</NoticeRow>
						</button>
					{:else}
						<div class="empty">Nothing yet</div>
					{/each}
				</div>
				<ScrollThumb scroller={listEl} top={4} />
			</div>
		</div>
	{/if}
{/if}

<style>
	.bell {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		margin-bottom: 6px;
		padding: 0;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
		flex-shrink: 0;
	}

	.bell:hover,
	.bell.on {
		background: var(--color-surface);
		color: var(--color-text-secondary);
	}

	.dot {
		position: absolute;
		top: 6px;
		right: 6px;
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: var(--color-accent);
	}

	.panel {
		position: fixed;
		z-index: 1000;
		display: flex;
		flex-direction: column;
		width: 340px;
		max-width: calc(100vw - 16px);
		max-height: min(412px, calc(100vh - 60px));
		box-sizing: border-box;
		padding: 4px;
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: 8px;
		background: var(--color-bg);
		box-shadow: var(--menu-shadow);
		color: var(--color-text-primary);
		font-family: var(--font-ui);
		font-size: 13px;
		line-height: 1.4;
		outline: none;
	}

	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-shrink: 0;
		height: 34px;
		box-sizing: border-box;
		margin: -4px -4px 4px;
		padding: 0 12px;
		border-bottom: 1px solid var(--menu-search-divider);
		color: var(--color-ui-muted);
		font-size: 12px;
	}

	.all {
		padding: 0;
		border: none;
		background: transparent;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}

	.all:hover {
		color: var(--color-text-primary);
	}

	.body {
		position: relative;
		display: flex;
		flex-direction: column;
		min-height: 0;
		margin: -4px;
	}

	.list {
		min-height: 0;
		padding: 4px;
		overflow-y: auto;
		scrollbar-width: none;
	}

	.row {
		display: block;
		width: 100%;
		box-sizing: border-box;
		padding: 7px 8px;
		border: none;
		border-radius: 5px;
		background: transparent;
		cursor: pointer;
	}

	.row:hover,
	.row:focus-visible {
		background: var(--menu-item-hover);
	}

	.row.gone {
		cursor: default;
	}

	.empty {
		padding: 8px 10px;
		color: var(--color-ui-muted);
		font-size: 12px;
	}
</style>
