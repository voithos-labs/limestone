<script lang="ts">
	import { returnFocus, typing } from '#lib/focus.js';
	import { tick, untrack } from 'svelte';
	import { Check, ChevronRight, Search, Plus } from '@lucide/svelte';
	import Menu from './Menu.svelte';
	import type { MenuItem, MenuEntry } from '#lib/overlays.svelte.js';
	import { isMenuItem as isItem } from '#lib/overlays.svelte.js';

	let {
		open = $bindable(false),
		anchor,
		items,
		selected,
		selectedValues = [],
		multiple = false,
		onSelect,
		onCreate,
		minWidth = 160,
		maxWidth,
		searchable = false,
		placeholder = 'Search…',
		placement = 'bottom',
		header
	}: {
		open: boolean;
		anchor: HTMLElement | null;
		items: MenuEntry[];
		selected?: string;
		selectedValues?: string[];
		multiple?: boolean;
		onSelect: (value: string) => void;
		onCreate?: (query: string) => void;
		minWidth?: number;
		maxWidth?: number;
		searchable?: boolean;
		placeholder?: string;
		placement?: 'bottom' | 'right';
		header?: import('svelte').Snippet;
	} = $props();

	const uid = $props.id();

	function isChecked(value: string): boolean {
		return multiple ? selectedValues.includes(value) : selected === value;
	}

	let menuEl: HTMLDivElement | null = $state(null);
	let pos: { top: number; left: number } = $state({ top: 0, left: 0 });
	let activeIndex = $state(-1);
	let query = $state('');
	let searchEl: HTMLInputElement | null = $state(null);
	let flyout: string | null = $state(null);
	let flyoutAnchor: HTMLElement | null = $state(null);

	const filtered = $derived(
		!searchable || query.trim() === ''
			? items
			: items.filter(
					(i): i is MenuItem =>
						isItem(i) && i.label.toLowerCase().includes(query.trim().toLowerCase())
				)
	);

	const actionable = $derived(filtered.filter(isItem));

	const flyoutMenu = $derived(actionable.find((i) => i.value === flyout)?.menu);

	const showCreate = $derived(
		searchable &&
			!!onCreate &&
			query.trim() !== '' &&
			!items.some((i) => isItem(i) && i.label.toLowerCase() === query.trim().toLowerCase())
	);
	const navCount = $derived(actionable.length + (showCreate ? 1 : 0));

	function doCreate() {
		const q = query.trim();
		if (!q) return;
		onCreate?.(q);
		query = '';
		if (!multiple) open = false;
	}

	function position() {
		if (!anchor || !menuEl) return;
		const a = anchor.getBoundingClientRect();
		const m = menuEl.getBoundingClientRect();
		const margin = 4;
		let top: number;
		let left: number;
		if (placement === 'right') {
			top = a.top;
			left = a.right + margin;
			if (left + m.width > window.innerWidth - 8) {
				left = Math.max(8, a.left - m.width - margin);
			}
			if (top + m.height > window.innerHeight - 8) {
				top = Math.max(8, window.innerHeight - 8 - m.height);
			}
		} else {
			top = a.bottom + margin;
			left = a.left;
			if (top + m.height > window.innerHeight - 8) {
				top = Math.max(8, a.top - m.height - margin);
			}
			if (left + m.width > window.innerWidth - 8) {
				left = Math.max(8, a.right - m.width);
			}
		}
		pos = { top: Math.round(top), left: Math.round(left) };
	}

	function onDocPointerDown(e: PointerEvent) {
		if (!open) return;
		if (menuEl?.contains(e.target as Node)) return;
		if (anchor?.contains(e.target as Node)) return;
		if (flyoutMenu && (e.target as Element).closest('.menu')) return;
		open = false;
	}

	function revealActive(block: ScrollLogicalPosition) {
		void tick().then(() => menuEl?.querySelector('.menu-item.active')?.scrollIntoView({ block }));
	}

	function onKey(e: KeyboardEvent) {
		if (!open || flyoutMenu) return;
		if (e.key === 'Escape') {
			open = false;
			e.preventDefault();
			return;
		}
		if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) {
			activeIndex = navCount === 0 ? -1 : activeIndex < 0 ? 0 : (activeIndex + 1) % navCount;
			revealActive('nearest');
			e.preventDefault();
		} else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) {
			activeIndex =
				navCount === 0
					? -1
					: activeIndex < 0
						? navCount - 1
						: (activeIndex - 1 + navCount) % navCount;
			revealActive('nearest');
			e.preventDefault();
		} else if (e.key === 'ArrowRight' && actionable[activeIndex]?.menu) {
			activate(actionable[activeIndex]);
			e.preventDefault();
		} else if (e.key === 'Enter') {
			if (activeIndex >= 0 && actionable[activeIndex]) {
				activate(actionable[activeIndex]);
			} else if (showCreate && activeIndex === actionable.length) {
				doCreate();
			}
			e.preventDefault();
		}
	}

	let wasOpen = false;

	$effect(() => {
		const isOpen = open;
		if (isOpen && !wasOpen) {
			wasOpen = true;
			untrack(() => {
				if (query !== '') query = '';
				flyout = null;
				activeIndex = actionable.findIndex((i) => i.value === selected);
				if (activeIndex < 0 && actionable.length > 0) activeIndex = 0;
			});
			queueMicrotask(() => {
				position();
				if (searchable) searchEl?.focus();
				else if (!typing()) menuEl?.focus({ preventScroll: true });
				revealActive('center');
			});
			window.addEventListener('resize', position);
			window.addEventListener('scroll', position, true);
			document.addEventListener('pointerdown', onDocPointerDown);
			document.addEventListener('keydown', onKey);
			return () => {
				window.removeEventListener('resize', position);
				window.removeEventListener('scroll', position, true);
				document.removeEventListener('pointerdown', onDocPointerDown);
				document.removeEventListener('keydown', onKey);
			};
		}
		if (!isOpen && wasOpen) {
			wasOpen = false;
		}
	});

	$effect(() => {
		query;
		if (open) {
			queueMicrotask(position);
			untrack(() => {
				if (navCount > 0 && (activeIndex < 0 || activeIndex >= navCount)) {
					activeIndex = 0;
				}
			});
		}
	});

	function activate(entry: MenuItem) {
		if (entry.menu) {
			flyoutAnchor = menuEl?.querySelector(`[data-mi="${CSS.escape(entry.value)}"]`) ?? null;
			flyout = flyout === entry.value ? null : entry.value;
			return;
		}
		onSelect(entry.value);
		if (!multiple && !entry.keepOpen) open = false;
	}
</script>

{#if open}
	<div
		class="menu"
		bind:this={menuEl}
		style:top="{pos.top}px"
		style:left="{pos.left}px"
		style:min-width="{minWidth}px"
		style:max-width={maxWidth ? `${maxWidth}px` : null}
		use:returnFocus
		role="menu"
		tabindex="-1"
		aria-activedescendant={activeIndex >= 0 ? `${uid}-${activeIndex}` : undefined}
	>
		{#if header}
			<div class="menu-header">{@render header()}</div>
		{/if}
		{#if searchable}
			<div class="search-row">
				<Search size={13} strokeWidth={1.75} />
				<input
					class="search-input"
					type="text"
					bind:value={query}
					bind:this={searchEl}
					{placeholder}
					aria-label={placeholder}
					aria-activedescendant={activeIndex >= 0 ? `${uid}-${activeIndex}` : undefined}
				/>
			</div>
		{/if}
		<div class="list" onmouseleave={() => (activeIndex = -1)} role="presentation">
			{#each filtered as entry, i (isItem(entry) ? entry.value : 'd' + i)}
				{#if isItem(entry)}
					{@const Icon = entry.icon}
					{@const itemIdx = actionable.indexOf(entry)}
					<button
						class="menu-item"
						class:active={activeIndex === itemIdx || flyout === entry.value}
						class:selected={isChecked(entry.value)}
						class:danger={entry.danger}
						type="button"
						id="{uid}-{itemIdx}"
						role={multiple || selected !== undefined ? 'menuitemcheckbox' : 'menuitem'}
						aria-haspopup={entry.menu ? 'menu' : undefined}
						aria-expanded={entry.menu ? flyout === entry.value : undefined}
						aria-checked={multiple || selected !== undefined ? isChecked(entry.value) : undefined}
						tabindex="-1"
						data-mi={entry.value}
						onclick={() => activate(entry)}
						onmouseenter={() => (activeIndex = itemIdx)}
					>
						{#if Icon}
							<span class="item-icon"><Icon size={13} strokeWidth={1.75} /></span>
						{/if}
						<span class="item-label" style:font-family={entry.font}>{entry.label}</span>
						{#if entry.hint}<span class="item-hint">{entry.hint}</span>{/if}
						{#if isChecked(entry.value)}
							<Check size={13} strokeWidth={2} />
						{/if}
						{#if entry.menu}
							<span class="item-more"><ChevronRight size={13} strokeWidth={2} /></span>
						{/if}
					</button>
				{:else if entry.section}
					<div class="menu-section">{entry.section}</div>
				{:else}
					<div class="menu-divider" role="separator"></div>
				{/if}
			{:else}
				{#if !showCreate}
					<div class="empty">No results</div>
				{/if}
			{/each}
			{#if showCreate}
				<button
					class="menu-item"
					class:active={activeIndex === actionable.length}
					type="button"
					id="{uid}-{actionable.length}"
					role="menuitem"
					tabindex="-1"
					onclick={doCreate}
					onmouseenter={() => (activeIndex = actionable.length)}
				>
					<span class="item-icon"><Plus size={13} strokeWidth={1.75} /></span>
					<span class="item-label">Create "{query.trim()}"</span>
				</button>
			{/if}
		</div>
	</div>
	{#if flyoutMenu}
		<Menu
			bind:open={() => true, (v) => !v && (flyout = null)}
			anchor={flyoutAnchor}
			placement="right"
			{...flyoutMenu}
			onSelect={(value) => {
				flyoutMenu?.onSelect(value);
				open = false;
			}}
		/>
	{/if}
{/if}

<style>
	.menu {
		outline: none;
		position: fixed;
		z-index: 1000;
		background: var(--color-bg);
		border: 1px solid var(--color-border);
		border-radius: 8px;
		box-shadow: var(--menu-shadow);
		padding: 4px;
		font-family: var(--font-ui);
		font-size: 13px;
		line-height: 1.4;
		color: var(--color-text-primary);
		max-height: 360px;
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}

	.menu-header {
		margin: -4px -4px 4px;
		padding: 6px;
		border-bottom: 1px solid var(--menu-search-divider);
	}

	.search-row {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-shrink: 0;
		box-sizing: border-box;
		height: 34px;
		margin: -4px -4px 4px;
		padding: 0 12px;
		border-bottom: 1px solid var(--menu-search-divider);
		color: var(--color-ui-muted);
	}

	.search-row :global(svg) {
		flex-shrink: 0;
	}

	.search-input {
		flex: 1;
		min-width: 0;
		border: 0;
		background: transparent;
		font: inherit;
		font-size: 13px;
		color: var(--color-text-primary);
		outline: none;
		padding: 0;
	}

	.search-input::placeholder {
		color: var(--color-ui-dulled);
	}

	.list {
		overflow-y: auto;
		flex: 1;
		scrollbar-width: thin;
		scrollbar-color: var(--menu-scrollbar-thumb) transparent;
	}

	.list::-webkit-scrollbar {
		width: 5px;
	}

	.list::-webkit-scrollbar-track {
		background: transparent;
	}

	.list::-webkit-scrollbar-thumb {
		background: var(--menu-scrollbar-thumb);
		border-radius: 3px;
	}

	.list::-webkit-scrollbar-thumb:hover {
		background: var(--menu-scrollbar-thumb-hover);
	}

	/* a size smaller than the label, so it sits on the label's baseline rather than centred */
	.item-hint {
		align-self: baseline;
		line-height: 20px;
		margin-left: auto;
		padding-left: 16px;
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.item-more {
		display: inline-flex;
		margin-left: auto;
		padding-left: 12px;
		color: var(--color-ui-muted);
	}

	.menu-item {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		height: 30px;
		padding: 0 8px 0 10px;
		border: 0;
		background: transparent;
		border-radius: 5px;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
		white-space: nowrap;
	}

	.menu-item.active {
		background: var(--menu-item-hover);
	}

	.menu-item.selected :global(svg) {
		color: var(--color-accent);
	}

	.menu-item.danger,
	.menu-item.danger .item-icon {
		color: var(--error-fg);
	}

	.item-icon {
		display: inline-flex;
		align-items: center;
		color: var(--color-ui-muted);
		flex-shrink: 0;
	}

	.item-label {
		align-self: baseline;
		flex: 1;
		line-height: 30px;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.empty {
		padding: 8px 10px;
		color: var(--color-ui-muted);
		font-size: 12px;
	}

	.menu-divider {
		height: 1px;
		margin: 4px 6px;
		background: var(--color-border);
	}

	.menu-section {
		margin-top: 4px;
		padding: 8px 10px 2px;
		border-top: 1px solid var(--color-border);
		color: var(--color-ui-dulled);
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.menu-section:first-child {
		margin-top: 0;
		border-top: none;
	}
</style>
