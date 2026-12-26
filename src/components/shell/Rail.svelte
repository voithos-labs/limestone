<script lang="ts">
	import { untrack } from 'svelte';
	import type Session from '#lib/models/Session.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import View, { onAppViewChange, onViewFileChange } from '#lib/models/View.svelte.js';
	import {
		contextMenu,
		ctxMenu,
		mark,
		palette,
		reportError,
		type CtxEntry
	} from '#lib/overlays.svelte.js';
	import { folderIdPath, folderIdSource } from '#lib/models/Folder.js';
	import { getViewIcon } from '#lib/views/filterDisplay.js';
	import {
		canMoveInto,
		isMove,
		moveIntoWithUndo,
		movingNow,
		readMove
	} from '#lib/views/move.svelte.js';
	import { groupProjects, nextPin } from '#lib/views/project.svelte.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import { cloudAccount, displayName } from '#lib/services/cloud.js';
	import { getCurrentWindow } from '@tauri-apps/api/window';
	import Avatar from '../ui/Avatar.svelte';
	import {
		GripVertical,
		LayoutGridCircles,
		Users,
		FolderInput,
		Plus,
		Settings,
		CircleUser,
		PanelLeftClose,
		PanelLeftOpen,
		Pin,
		PinOff,
		TextAlignStart,
		Sun
	} from '@lucide/svelte';

	let {
		session,
		grip,
		peek = $bindable()
	}: { session: Session; grip: boolean; peek: boolean | 'held' | null } = $props();

	const editor = $derived(session.editors[0]);
	const shown = $derived(editor.shownPlace);

	let projects: View[] = $state([]);
	const groups = $derived(groupProjects(projects, shown));
	const pinned = $derived(groups.pinned);
	const others = $derived(groups.recent);
	const inside = $derived.by(() => {
		const content = session.active.focusedTab?.content;
		let sourceId: string;
		let path: string;
		if (content?.type === 'markdown' || content?.type === 'pdf') {
			path = content.handle.relPath;
			sourceId = content.handle.source.id;
		} else if (content?.type === 'view' && content.view.unit?.startsWith('folder:')) {
			path = `${folderIdPath(content.view.unit)}/`;
			sourceId = folderIdSource(content.view.unit);
		} else return null;
		let nearest: { id: string; depth: number } | null = null;
		for (const v of projects) {
			if (!v.unit?.startsWith('folder:') || folderIdSource(v.unit) !== sourceId) continue;
			const dir = folderIdPath(v.unit);
			if (dir && !path.startsWith(`${dir}/`)) continue;
			if (!nearest || dir.length > nearest.depth) nearest = { id: v.id, depth: dir.length };
		}
		return nearest?.id ?? null;
	});
	let account = $state<{ url: string; email: string; id: string } | null>(null);
	let name = $state('');

	let ordering = false;

	function loadProjects() {
		if (ordering) return;
		View.listSaved()
			.then((saved) => {
				if (ordering) return;
				projects = saved.filter((v) => !v.builtin);
			})
			.catch((e) => console.error('rail projects failed', e));
	}

	$effect(() => {
		void editor.focused;
		loadProjects();
	});

	$effect(() => {
		const stops = [onAppViewChange(loadProjects), onViewFileChange(loadProjects)];
		return () => stops.forEach((stop) => stop());
	});

	async function togglePin(v: View) {
		try {
			await View.patch(v.id, { pinned: v.pinned ? 0 : nextPin(projects) });
			loadProjects();
		} catch (e) {
			reportError(e, `${mark('project', v.slug)} couldn't be ${v.pinned ? 'unpinned' : 'pinned'}.`);
		}
	}

	const DRAG_PX = 4;
	const SLOT = 36;
	let dragId: string | null = $state(null);
	let dragFrom = $state(0);
	let dragTo = $state(0);
	let dragY = $state(0);
	let stopDrag: (() => void) | null = null;

	function armDrag(e: PointerEvent, v: View) {
		if (e.button !== 0 || pinned.length < 2 || ordering) return;
		const y = e.clientY;
		const from = pinned.indexOf(v);
		const last = pinned.length - 1;
		const move = (ev: PointerEvent) => {
			const dy = ev.clientY - y;
			if (!dragId) {
				if (Math.abs(dy) < DRAG_PX) return;
				dragId = v.id;
				dragFrom = from;
			}
			dragY = Math.max(-from * SLOT, Math.min((last - from) * SLOT, dy));
			dragTo = from + Math.round(dragY / SLOT);
		};
		const up = () => {
			const moved = dragId;
			const to = dragTo;
			stop();
			if (!moved) return;
			if (to !== from) void movePin(moved, to);
		};
		const key = (ev: KeyboardEvent) => {
			if (ev.key !== 'Escape' || !dragId) return;
			ev.preventDefault();
			ev.stopPropagation();
			stop();
		};
		const stop = () => {
			dragId = null;
			dragY = 0;
			stopDrag = null;
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', stop);
			window.removeEventListener('blur', stop);
			window.removeEventListener('keydown', key, true);
		};
		stopDrag?.();
		stopDrag = stop;
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', stop);
		window.addEventListener('blur', stop);
		window.addEventListener('keydown', key, true);
	}

	$effect(() => () => stopDrag?.());

	function shift(v: View, i: number): string | undefined {
		if (!dragId) return undefined;
		if (v.id === dragId) return `translateY(${dragY}px)`;
		if (i > dragFrom && i <= dragTo) return `translateY(${-SLOT}px)`;
		if (i < dragFrom && i >= dragTo) return `translateY(${SLOT}px)`;
		return undefined;
	}

	async function movePin(id: string, to: number) {
		const order = pinned.filter((v) => v.id !== id);
		const moved = pinned.find((v) => v.id === id);
		if (!moved) return;
		order.splice(to, 0, moved);
		const changed = order.map((v, i) => ({ v, at: i + 1 })).filter(({ v, at }) => v.pinned !== at);
		ordering = true;
		for (const { v, at } of changed) v.pinned = at;
		try {
			for (const { v, at } of changed) await View.patch(v.id, { pinned: at });
		} catch (e) {
			reportError(e, "The new order of your pinned projects couldn't be saved.");
		} finally {
			ordering = false;
			loadProjects();
		}
	}

	let overId: string | null = $state(null);

	function takes(v: View) {
		return !!v.unit?.startsWith('folder:') && canMoveInto(v.unit, movingNow());
	}

	function onMoveOver(e: DragEvent, v: View) {
		if (!isMove(e) || !takes(v)) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		overId = v.id;
	}

	function onMoveDrop(e: DragEvent, v: View) {
		overId = null;
		const p = isMove(e) ? readMove(e) : null;
		if (!p || !v.unit || !takes(v)) return;
		e.preventDefault();
		void moveIntoWithUndo(v.unit, p, v.slug);
	}

	function projectMenu(v: View): CtxEntry[] {
		return [
			{
				label: v.pinned ? 'Unpin' : 'Pin',
				icon: v.pinned ? PinOff : Pin,
				action: () => void togglePin(v)
			},
			{ divider: true },
			...barMenu()
		];
	}

	function barMenu(): CtxEntry[] {
		return [
			{
				label: session.railNamed ? 'Hide names' : 'Show names',
				icon: TextAlignStart,
				action: () => void session.settings.set('appearance.sidebar_names', !session.railNamed)
			},
			{
				label: session.railed ? 'Hide sidebar' : 'Keep sidebar open',
				icon: session.railed ? PanelLeftClose : PanelLeftOpen,
				action: () => void session.toggleRail()
			}
		];
	}

	const REACH = 32;
	const SLACK = 24;
	const OPEN_MS = 0;
	const CLOSE_MS = 150;
	let railEl: HTMLElement | null = $state(null);
	let docked = false;

	$effect(() => {
		if (session.railed) {
			docked = true;
			return;
		}
		let wanted = untrack(() => railEl?.matches(':hover') ?? false);
		if (wanted) peek = 'held';
		else if (docked) peek = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const want = (next: boolean) => {
			if (next === wanted) return;
			wanted = next;
			clearTimeout(timer);
			if (next !== !!peek) timer = setTimeout(() => (peek = next), next ? OPEN_MS : CLOSE_MS);
		};
		const track = (e: MouseEvent) => {
			if (contextMenu.open || (e.type === 'pointermove' && e.buttons)) return;
			const at = e.target instanceof Element ? e.target : null;
			const { offsetTop = 0, offsetWidth = 0 } = railEl ?? {};
			const near = peek
				? e.clientX < offsetWidth + SLACK
				: e.clientX < REACH &&
					e.clientY > offsetTop &&
					!at?.closest('.overlay, .layer.lifted, [aria-modal]');
			want(near);
		};
		const leave = () => {
			if (!contextMenu.open) want(false);
		};
		window.addEventListener('pointermove', track);
		window.addEventListener('dragover', track);
		document.documentElement.addEventListener('mouseleave', leave);
		return () => {
			clearTimeout(timer);
			peek = null;
			window.removeEventListener('pointermove', track);
			window.removeEventListener('dragover', track);
			document.documentElement.removeEventListener('mouseleave', leave);
		};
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

	function press(run: () => void, arm?: (e: PointerEvent) => void) {
		return {
			onpointerdown: (e: PointerEvent) => {
				if (e.button !== 0) return;
				arm?.(e);
				run();
			},
			onmousedown: (e: MouseEvent) => e.preventDefault(),
			onclick: (e: MouseEvent) => {
				if (e.detail === 0) run();
			}
		};
	}

	function show(tab: TabState) {
		session.activate(editor, true);
		editor.showPlace(tab);
	}

	function openPage(kind: 'account' | 'sources' | 'settings') {
		session.activate(editor, true);
		editor.focusTab({ kind });
	}

	function drag(e: MouseEvent) {
		if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
		getCurrentWindow().startDragging();
	}
</script>

{#snippet project(v: View, i = -1)}
	{@const Icon = getViewIcon(v)}
	<button
		class="item"
		class:active={shown === v.id}
		class:sliding={i >= 0 && dragId !== null}
		class:dragged={dragId === v.id}
		class:over={overId === v.id}
		class:inside={inside === v.id && shown !== v.id}
		style:transform={i >= 0 ? shift(v, i) : undefined}
		title={v.slug}
		tabindex="-1"
		use:ctxMenu={() => projectMenu(v)}
		ondragover={(e) => onMoveOver(e, v)}
		ondragleave={() => overId === v.id && (overId = null)}
		ondrop={(e) => onMoveDrop(e, v)}
		{...press(() => show(TabState.forView(v)), i >= 0 ? (e) => armDrag(e, v) : undefined)}
	>
		<span class="mark">
			{#if v.emoji}<span class="emoji">{v.emoji}</span>{:else}<Icon size={16} />{/if}
		</span>
		{@render label(v.slug)}
	</button>
{/snippet}

{#snippet label(text: string)}
	{#if session.railNamed}<span class="label">{text}</span>{/if}
{/snippet}

<aside
	class="rail"
	class:floating={!session.railed}
	class:peek={!!peek}
	bind:this={railEl}
	use:ctxMenu={barMenu}
	aria-label="Places and projects"
	data-arrows=".item"
	onmousedown={drag}
	role="navigation"
>
	{#if grip}
		<div class="grip"><GripVertical size={16} /></div>
	{/if}
	<div class="items">
		<div class="rule top"></div>
		<button
			class="item"
			class:active={shown === 'home'}
			title="Home"
			tabindex="-1"
			{...press(() => show(TabState.forHome()))}
		>
			<span class="mark"><LayoutGridCircles size={16} /></span>
			{@render label('Home')}
			{#if shown === 'home'}<span class="notch"></span>{/if}
		</button>
		<button
			class="item"
			class:active={shown === 'today'}
			title="Today"
			tabindex="-1"
			{...press(() => show(TabState.forToday()))}
		>
			<span class="mark"><Sun size={16} /></span>
			{@render label('Today')}
		</button>
		<button
			class="item"
			class:active={shown === 'shared'}
			title="Shared"
			tabindex="-1"
			{...press(() => show(TabState.forShared()))}
		>
			<span class="mark"><Users size={16} /></span>
			{@render label('Shared')}
		</button>
		<div class="rule"></div>
		{#each pinned as v, i (v.id)}
			{@render project(v, i)}
		{/each}
		{#if pinned.length && others.length}<div class="rule"></div>{/if}
		{#each others as v (v.id)}
			{@render project(v)}
		{/each}
		<button
			class="item add"
			title="Find or create a project"
			tabindex="-1"
			onclick={() => palette.showProjects()}
		>
			<span class="mark"><Plus size={16} /></span>
			{@render label('Find or create')}
		</button>
	</div>
	<div class="fixed">
		<button
			class="item"
			class:active={editor.isTabFocused({ kind: 'sources' })}
			title="Sources"
			tabindex="-1"
			{...press(() => openPage('sources'))}
		>
			<span class="mark"><FolderInput size={16} /></span>
			{@render label('Sources')}
		</button>
		<button
			class="item"
			class:active={editor.isTabFocused({ kind: 'account' })}
			title={account ? name || account.email : 'Account'}
			tabindex="-1"
			{...press(() => openPage('account'))}
		>
			<span class="mark">
				{#if account}
					<Avatar seed={account.id} name={name || account.email} size={22} />
				{:else}
					<CircleUser size={17} />
				{/if}
			</span>
			{@render label(account ? name || account.email : 'Account')}
		</button>
		<button
			class="item"
			class:active={editor.isTabFocused({ kind: 'settings' })}
			title="Settings"
			tabindex="-1"
			{...press(() => openPage('settings'))}
		>
			<span class="mark"><Settings size={16} /></span>
			{@render label('Settings')}
		</button>
		<div class="rule"></div>
		<button
			class="item"
			title={session.railed ? 'Hide sidebar' : 'Keep sidebar open'}
			tabindex="-1"
			{...press(() => void session.toggleRail())}
		>
			<span class="mark">
				{#if session.railed}<PanelLeftClose size={16} />{:else}<PanelLeftOpen size={16} />{/if}
			</span>
			{@render label(session.railed ? 'Hide sidebar' : 'Keep sidebar open')}
		</button>
	</div>
</aside>

<style>
	.rail {
		position: relative;
		z-index: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		min-height: 0;
		padding-bottom: 26px;
	}

	.rail.floating {
		position: fixed;
		z-index: 50;
		top: var(--nav-bar-height);
		bottom: 0;
		left: 0;
		width: var(--rail-width);
		visibility: hidden;
		opacity: 0;
		transform: translateX(calc(12px - 100%));
		transition:
			transform var(--peek-time) ease-out,
			opacity var(--peek-time) ease-out,
			visibility var(--peek-time);
	}

	.rail.floating.peek {
		visibility: visible;
		opacity: 1;
		transform: none;
	}

	.grip {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		align-self: flex-start;
		width: 48px;
		height: var(--nav-bar-height);
		padding-top: 2px;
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
		width: calc(100% + 12px);
		margin-right: -12px;
		padding: 8px 12px 0 0;
		pointer-events: none;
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
		flex-shrink: 0;
		width: calc(100% - 14px);
		height: 32px;
		padding: 0;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--color-ui-muted);
		font: inherit;
		cursor: pointer;
		position: relative;
		pointer-events: auto;
	}

	.mark {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 34px;
	}

	.label {
		min-width: 0;
		padding-right: 8px;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		font-size: 13px;
	}

	.item:hover {
		background: var(--chip-bg);
		color: var(--color-ui-dulled);
	}

	.item.sliding:not(.dragged) {
		transition: transform 140ms ease;
	}

	.item.dragged {
		z-index: 1;
		cursor: grabbing;
	}

	.item.dragged:not(.active) {
		background: var(--chip-bg-hover);
	}

	.item.active {
		width: calc(100% - 6px);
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

	.item.inside {
		color: var(--color-ui-dulled);
	}

	.item.inside::before {
		content: '';
		position: absolute;
		left: -6px;
		top: 9px;
		width: 3px;
		height: 14px;
		border-radius: 0 2px 2px 0;
		background: var(--color-ui-muted);
	}

	.item.over {
		background: var(--chip-bg-hover);
		box-shadow: inset 0 0 0 1.5px var(--color-accent);
	}

	.notch {
		display: none;
		position: absolute;
		top: -16px;
		left: 100%;
		width: 12px;
		height: 64px;
		background: var(--color-surface);
		clip-path: path(
			'M0 11.67 H4 A5 5 0 0 0 6.5 16 A5 5 0 0 1 9 20.33 V43.67 A5 5 0 0 1 6.5 48 A5 5 0 0 0 4 52.33 H0 Z'
		);
		pointer-events: none;
	}

	/* :global(.app-layout:has(.content-area:first-of-type .home .banner)) .notch {
		display: block;
	} */

	.item.add {
		color: var(--color-ui-dulled);
	}

	.emoji {
		font-size: 15px;
		line-height: 1;
	}

	.rule {
		flex-shrink: 0;
		width: calc(100% - 30px);
		height: 1px;
		margin: 4px 0 4px 14px;
		background: var(--color-border);
	}

	.rule.top {
		margin-top: 0;
		margin-bottom: 10px;
	}

	.item:focus-visible {
		box-shadow: none;
		background:
			var(--focus-mark) 0 50% / 2px 14px no-repeat,
			var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.item.active:focus-visible {
		background:
			var(--focus-mark) 3px 50% / 2px 14px no-repeat,
			var(--color-surface);
	}
</style>
