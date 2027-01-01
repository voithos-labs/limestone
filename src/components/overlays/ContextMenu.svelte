<script lang="ts">
	import { byKeyboard, returnFocus, typing } from '#lib/focus.js';
	import { contextMenu, isCtxItem, type CtxEntry, type CtxItem } from '#lib/overlays.svelte.js';
	import { besideMenu } from '#lib/util/flyout.js';
	import { flushSync, onMount, tick } from 'svelte';
	import { Check, ChevronRight } from '@lucide/svelte';

	let menuEl: HTMLDivElement | null = $state(null);
	let pos: { top: number; left: number } | null = $state(null);

	const SWITCH_MS = 120;
	let trail: { key: string; row: HTMLElement }[] = $state.raw([]);
	let flyEls: (HTMLDivElement | null)[] = $state([]);
	let panelEl: HTMLDivElement | null = $state(null);
	let switching = 0;
	let typed = false;

	const keyOf = (e: CtxItem) => e.id ?? e.label;
	const chain = $derived.by(() => {
		const levels: CtxEntry[][] = [];
		let items = contextMenu.items;
		for (const step of trail) {
			const e = items.filter(isCtxItem).find((e) => keyOf(e) === step.key);
			if (e?.panel) return { levels, panel: { ...e.panel, row: step.row } };
			if (!e?.children?.length) break;
			levels.push((items = e.children));
		}
		return { levels, panel: null };
	});

	$effect(() => {
		if (!contextMenu.open) (stay(), (trail = []));
	});

	function stay() {
		clearTimeout(switching);
	}

	function openFly(depth: number, entry: CtxItem, row: HTMLElement) {
		stay();
		const key = keyOf(entry);
		if (trail[depth]?.key === key) {
			if (trail.length > depth + 1) trail = trail.slice(0, depth + 1);
			return;
		}
		typed = false;
		trail = [...trail.slice(0, depth), ...(entry.children || entry.panel ? [{ key, row }] : [])];
	}

	function onEnter(depth: number, entry: CtxItem, row: HTMLElement) {
		stay();
		if (typed && panelEl) return;
		if (trail.length <= depth) openFly(depth, entry, row);
		else switching = window.setTimeout(() => openFly(depth, entry, row), SWITCH_MS);
	}

	function beside(node: HTMLElement, row: HTMLElement) {
		const at = besideMenu(row, node.getBoundingClientRect());
		if (at) Object.assign(node.style, { top: `${at.top}px`, left: `${at.left}px` });
	}

	// Menus flip rather than slide: against the right edge the menu opens leftwards from the
	// pointer, against the bottom it opens upwards, as every desktop menu does
	let reflow = $state(0);
	$effect(() => {
		if (!contextMenu.open || !contextMenu.anchor) return;
		const bump = () => reflow++;
		window.addEventListener('scroll', bump, true);
		window.addEventListener('resize', bump);
		return () => {
			window.removeEventListener('scroll', bump, true);
			window.removeEventListener('resize', bump);
		};
	});

	$effect(() => {
		if (!contextMenu.open || !menuEl) {
			pos = null;
			return;
		}
		void reflow;
		const m = menuEl.getBoundingClientRect();
		const a = contextMenu.anchor?.getBoundingClientRect();
		let left = a ? a.left : contextMenu.x;
		let top = a ? a.bottom + 4 : contextMenu.y;
		if (left + m.width > window.innerWidth - 8)
			left = a ? a.right - m.width : contextMenu.x - m.width;
		if (top + m.height > window.innerHeight - 8)
			top = a ? a.top - 4 - m.height : contextMenu.y - m.height;
		pos = {
			top: Math.max(8, Math.min(top, window.innerHeight - 8 - m.height)),
			left: Math.max(8, Math.min(left, window.innerWidth - 8 - m.width))
		};
	});

	function select(item: CtxItem) {
		if (item.disabled) return;
		if (!item.keepOpen) contextMenu.close();
		item.action?.();
	}

	function onPointerDown(e: PointerEvent) {
		if (!contextMenu.open) return;
		const t = e.target as Node;
		if (panelEl?.contains(t)) return;
		if ([menuEl, ...flyEls].some((el) => el?.contains(t))) {
			if (panelEl && !typed && !trail.at(-1)?.row.contains(t))
				flushSync(() => (trail = trail.slice(0, -1)));
			return;
		}
		if (panelEl) setTimeout(() => contextMenu.close());
		else contextMenu.close();
	}

	$effect(() => {
		if (!contextMenu.open || !menuEl || typing()) return;
		(byKeyboard() ? stops(menuEl)[0] : menuEl)?.focus({ preventScroll: true });
	});

	function stops(root: HTMLElement | null | undefined): HTMLElement[] {
		return Array.from(
			root?.querySelectorAll<HTMLElement>('.ctx-item:not(:disabled), .swatch') ?? []
		);
	}

	async function enterFly(depth: number) {
		await tick();
		stops(flyEls[depth])[0]?.focus({ preventScroll: true });
	}

	function walk(root: HTMLElement | null, from: HTMLElement | null, dir: 1 | -1) {
		const swatch = from?.matches('.swatch');
		const all = stops(root).filter(
			(el) => el === from || !el.matches('.swatch') || (!swatch && !el.previousElementSibling)
		);
		const at = from ? all.indexOf(from) + dir : dir === 1 ? 0 : all.length - 1;
		all[(at + all.length) % all.length]?.focus();
	}

	function onKey(e: KeyboardEvent) {
		if (!contextMenu.open) return;
		const a = document.activeElement as HTMLElement | null;
		const roots = [menuEl, ...flyEls.slice(0, chain.levels.length)];
		const depth = Math.max(
			0,
			roots.findIndex((el) => el?.contains(a))
		);
		const root = roots[depth];
		const held = !!root?.contains(a);
		const from = held ? (a?.closest<HTMLElement>('.ctx-item, .swatch') ?? null) : null;
		const at = panelEl?.contains(a) ? trail.length : depth;
		const back = () => {
			trail[at - 1]?.row.focus({ preventScroll: true });
			trail = trail.slice(0, at - 1);
		};

		if (e.key === 'Escape') {
			if (at) back();
			else contextMenu.close();
		} else if (!held) return;
		else if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) walk(root, from, 1);
		else if (e.key === 'ArrowUp' || e.key === 'Tab') walk(root, from, -1);
		else if (e.key === 'Home') stops(root)[0]?.focus();
		else if (e.key === 'End') stops(root).at(-1)?.focus();
		else if (from?.matches('.swatch') && (e.key === 'ArrowRight' || e.key === 'ArrowLeft'))
			(
				(e.key === 'ArrowRight'
					? from.nextElementSibling
					: from.previousElementSibling) as HTMLElement | null
			)?.focus();
		else if (e.key === 'ArrowRight' && from) {
			if (from.matches('[aria-haspopup]')) from.click();
			else from.querySelector<HTMLElement>('.ctx-aux')?.focus();
		} else if (e.key === 'ArrowLeft' && from) {
			if (a !== from) from.focus();
			else if (at) back();
		} else if ((e.key === 'Enter' || e.key === ' ') && a !== from) a?.click();
		else return;
		e.preventDefault();
		e.stopPropagation();
	}

	function onPointerMove() {
		const a = document.activeElement;
		if (a !== menuEl && [menuEl, ...flyEls].some((el) => el?.contains(a)))
			menuEl?.focus({ preventScroll: true });
	}

	onMount(() => {
		// Never show the native context menu anywhere.
		const suppress = (e: MouseEvent) => e.preventDefault();
		const onBlur = () => contextMenu.close();
		window.addEventListener('contextmenu', suppress);
		window.addEventListener('pointerdown', onPointerDown, true);
		window.addEventListener('keydown', onKey, true);
		window.addEventListener('blur', onBlur);
		return () => {
			window.removeEventListener('contextmenu', suppress);
			window.removeEventListener('pointerdown', onPointerDown, true);
			window.removeEventListener('keydown', onKey, true);
			window.removeEventListener('blur', onBlur);
		};
	});
</script>

{#if contextMenu.open}
	<div
		class="ctx-menu"
		use:returnFocus
		onpointermove={onPointerMove}
		bind:this={menuEl}
		style:top="{(pos ?? { top: contextMenu.y, left: contextMenu.x }).top}px"
		style:left="{(pos ?? { top: contextMenu.y, left: contextMenu.x }).left}px"
		style:min-width="{contextMenu.minWidth}px"
		role="menu"
		tabindex="-1"
	>
		{#each contextMenu.items as entry}
			{@render item(entry, 0)}
		{/each}
	</div>
	{#each chain.levels as items, i (trail[i])}
		<div
			class="ctx-menu"
			onpointermove={onPointerMove}
			bind:this={flyEls[i]}
			use:beside={trail[i].row}
			role="menu"
			tabindex="-1"
		>
			{#each items as entry}
				{@render item(entry, i + 1)}
			{/each}
		</div>
	{/each}
	{#if chain.panel}
		{#key chain.panel.row}
			<div
				class="ctx-panel"
				role="presentation"
				bind:this={panelEl}
				onpointerover={stay}
				oninput={() => (typed = true)}
				oncontextmenucapture={(e) => {
					e.preventDefault();
					e.stopPropagation();
				}}
			>
				{@render chain.panel.draw(chain.panel.row, chain.panel.id)}
			</div>
		{/key}
	{/if}
{/if}

{#snippet item(entry: CtxEntry, depth: number)}
	{#if isCtxItem(entry)}
		{@const flies = !!entry.children || !!entry.panel}
		{@const flown = flies && trail[depth]?.key === keyOf(entry)}
		{@const Icon = entry.icon}
		<button
			class="ctx-item"
			class:danger={entry.danger}
			class:open={flown}
			type="button"
			role={entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
			aria-checked={entry.checked}
			aria-haspopup={flies ? 'menu' : undefined}
			aria-expanded={flies ? flown : undefined}
			tabindex="-1"
			disabled={entry.disabled}
			onclick={(e) => {
				if (flies) {
					openFly(depth, entry, e.currentTarget as HTMLElement);
					if (e.detail === 0) void enterFly(depth);
				} else select(entry);
			}}
			onpointerenter={(e) => onEnter(depth, entry, e.currentTarget as HTMLElement)}
		>
			{#if entry.emoji}
				<span class="ctx-icon ctx-emoji">{entry.emoji}</span>
			{:else if Icon}
				<span class="ctx-icon"><Icon size={14} strokeWidth={1.75} /></span>
			{/if}
			{#if entry.pill !== undefined}
				<span class="ctx-pill tag-c{entry.pill}">{entry.label}</span>
			{:else}
				<span class="ctx-label">{entry.label}</span>
			{/if}
			{#if flies}
				<span class="ctx-more"><ChevronRight size={13} strokeWidth={2} /></span>
			{:else if entry.checked}
				<span class="ctx-more"><Check size={13} strokeWidth={2.5} /></span>
			{:else if entry.aux}
				{@const Aux = entry.aux.icon}
				<span
					class="ctx-aux"
					role="button"
					tabindex="-1"
					title={entry.aux.label}
					onclick={(e) => {
						e.stopPropagation();
						contextMenu.close();
						entry.aux?.action();
					}}
				>
					<Aux size={13} strokeWidth={1.75} />
				</span>
			{/if}
		</button>
	{:else if 'swatches' in entry}
		<div class="ctx-swatches">
			{#each Array(16) as _, c}
				<button
					class="swatch tag-c{c}"
					tabindex="-1"
					class:active={entry.swatches.active === c}
					type="button"
					aria-label="Color {c}"
					onclick={() => {
						contextMenu.close();
						entry.swatches.pick(c);
					}}
				></button>
			{/each}
		</div>
	{:else if entry.label}
		<div class="ctx-group">{entry.label}</div>
	{:else}
		<div class="ctx-divider"></div>
	{/if}
{/snippet}

<style>
	.ctx-menu {
		outline: none;
		position: fixed;
		z-index: 2000;
		/* measured at its natural width: nothing wraps because the pointer was near an edge */
		white-space: nowrap;
		max-width: calc(100vw - 16px);
		min-width: 168px;
		padding: 4px;
		background: var(--color-bg);
		border: 1px solid var(--color-border);
		border-radius: 8px;
		box-shadow: var(--menu-shadow);
		font-family: var(--font-ui);
		font-size: 13px;
		color: var(--color-text-primary);
	}

	.ctx-panel {
		display: contents;
	}

	.ctx-panel > :global(*) {
		z-index: 2000;
	}

	.ctx-panel :global(.more) {
		display: none;
	}

	.ctx-item {
		display: flex;
		align-items: center;
		gap: 9px;
		width: 100%;
		padding: 7px 10px;
		border: none;
		border-radius: 5px;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.ctx-item:hover,
	.ctx-item:focus-within,
	.ctx-item:focus,
	.ctx-item.open {
		box-shadow: none;
		background: var(--menu-item-hover);
	}

	.ctx-more {
		display: inline-flex;
		align-items: center;
		margin-left: auto;
		padding-left: 12px;
		color: var(--color-ui-muted);
	}

	.ctx-item:disabled {
		opacity: 0.4;
		cursor: default;
	}

	.ctx-item:disabled:hover {
		background: transparent;
	}

	.ctx-icon {
		display: inline-flex;
		align-items: center;
		color: var(--color-ui-muted);
		flex-shrink: 0;
	}

	.ctx-emoji {
		width: 14px;
		justify-content: center;
		font-size: 13px;
		line-height: 1;
	}

	.ctx-item.danger,
	.ctx-item.danger .ctx-icon {
		color: var(--error-fg);
	}

	/* the row's second action: quiet until the row is hovered */
	.ctx-aux {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		margin: -4px -6px -4px auto;
		border-radius: 5px;
		color: var(--color-ui-muted);
		opacity: 0;
		transition:
			opacity 80ms ease,
			background-color 80ms ease;
	}

	.ctx-item:is(:hover, :focus-within) .ctx-aux {
		opacity: 1;
	}

	.ctx-aux:is(:hover, :focus) {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.ctx-pill {
		display: inline-flex;
		align-items: center;
		max-width: 180px;
		padding: 1px 8px;
		border-radius: 4px;
		font-size: 11px;
		line-height: 1.55;
		overflow: hidden;
		text-overflow: ellipsis;
		background: hsl(var(--tag-h, 0) var(--tag-s, 0%) var(--tag-bg-l, 90%));
		color: hsl(var(--tag-h, 0) var(--tag-s, 0%) var(--tag-fg-l, 30%));
	}

	.ctx-swatches {
		display: grid;
		grid-template-columns: repeat(8, 18px);
		gap: 5px;
		padding: 4px 6px;
	}

	.swatch {
		width: 18px;
		height: 18px;
		padding: 0;
		border: 1.5px solid transparent;
		border-radius: 5px;
		cursor: pointer;
		background: hsl(var(--tag-h, 0) var(--tag-s, 0%) var(--tag-bg-l, 90%));
	}

	.swatch.active {
		border-color: var(--color-text-primary);
	}

	.ctx-group {
		margin: 6px 0 2px;
		padding: 4px 10px 2px;
		border-top: 1px solid var(--color-border);
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		color: var(--color-ui-muted);
	}

	.ctx-group:first-child {
		border-top: none;
		margin-top: 0;
	}

	.ctx-divider {
		height: 1px;
		margin: 4px 6px;
		background: var(--color-border);
	}

	.swatch:focus-visible {
		box-shadow:
			0 0 0 2px var(--color-bg),
			0 0 0 3.5px var(--focus-ring);
	}
</style>
