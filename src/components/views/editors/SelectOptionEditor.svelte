<script lang="ts">
	import { returnFocus } from '#lib/focus.js';
	/**
	 * todo:
	 */
	import { untrack } from 'svelte';
	import { Check, Plus, Pencil, Trash2, ArrowLeft, X, EllipsisVertical } from '@lucide/svelte';
	import { contextMenu, ctxMenu, type CtxEntry } from '#lib/overlays.svelte.js';
	import type { ViewField } from '#lib/models/View.svelte.js';
	import {
		countOptionUses,
		isStatusField,
		saveStatuses,
		seenOptionValues,
		statusOptions
	} from '#lib/models/View.svelte.js';
	import { hashColor, statusKind } from '#lib/views/fieldValue.js';
	import StatusIcon from '../StatusIcon.svelte';

	interface TagOption {
		value: string;
		color: number;
		done?: boolean;
	}

	interface Props {
		open: boolean;
		anchor: HTMLElement | null;
		field: ViewField;
		value: unknown;
		multiple?: boolean;
		onChange: (value: unknown) => void;
		onRenameOption?: (oldValue: string, newValue: string | null) => void;
	}

	let {
		open = $bindable(false),
		anchor,
		field,
		value,
		multiple = false,
		onChange,
		onRenameOption
	}: Props = $props();

	let popEl: HTMLDivElement | null = $state(null);
	let searchEl: HTMLInputElement | null = $state(null);
	let pos: { top: number; left: number } = $state({ top: 0, left: 0 });
	let query = $state('');
	let confirmDeleteFor: string | null = $state(null);
	let deleteUses = $state(0);
	let renamingFor: string | null = $state(null);
	let renameDraft = $state('');
	let renameInput: HTMLInputElement | null = $state(null);

	function rowMenu(opt: TagOption): CtxEntry[] {
		return [
			{ label: 'Rename', icon: Pencil, action: () => startRename(opt) },
			{ divider: true, label: 'Color' },
			{ swatches: { active: opt.color, pick: (c) => setColor(opt.value, c) } },
			{ divider: true },
			...(status
				? [
						{
							label: 'Counts as done',
							icon: Check,
							checked: !!opt.done,
							keepOpen: true,
							action: () => toggleDone(opt)
						}
					]
				: []),
			{
				label: 'Delete option',
				icon: Trash2,
				danger: true,
				action: () => askDelete(opt)
			}
		];
	}

	function openRowMenu(e: MouseEvent, opt: TagOption) {
		e.stopPropagation();
		const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
		contextMenu.show(r.right, r.bottom + 4, () => rowMenu(opt));
	}

	async function askDelete(opt: TagOption) {
		renamingFor = null;
		deleteUses = status ? 0 : await countOptionUses(vf, opt.value).catch(() => 0);
		confirmDeleteFor = opt.value;
	}

	function startRename(opt: TagOption) {
		renamingFor = opt.value;
		renameDraft = opt.value;
		confirmDeleteFor = null;
		queueMicrotask(() => {
			renameInput?.focus();
			renameInput?.select();
		});
	}

	function commitRename(oldValue: string) {
		const next = renameDraft.trim();
		renamingFor = null;
		if (!next || next === oldValue) return;
		if (options.some((o) => o.value === next)) return; // avoid collision
		if (Array.isArray(vf.config.options)) {
			vf.config.options = vf.config.options.map((o: TagOption) =>
				o.value === oldValue ? { ...o, value: next } : o
			);
			persist();
		}
		// Update the live selection so the cell reflects the new label immediately
		if (selectedValues.includes(oldValue)) {
			onChange(multiple ? selectedValues.map((v) => (v === oldValue ? next : v)) : next);
		}
		onRenameOption?.(oldValue, next);
	}

	const vf = $derived(field as ViewField);
	const options = $derived((vf.config.options ?? []) as TagOption[]);

	// the todo status list lives in settings, and each side of done keeps at least one option
	const status = $derived(isStatusField(vf));
	function persist() {
		if (!status) return;
		saveStatuses(((vf.config.options ?? []) as TagOption[]).map((o) => ({ ...o, done: !!o.done })));
		vf.config.options = statusOptions();
	}

	async function adoptSeenValues() {
		if (status) return;
		const seen = await seenOptionValues(vf);
		const known = new Set(options.map((o) => o.value));
		const missing = seen.filter((v) => !known.has(v));
		if (missing.length === 0) return;
		vf.config.options = [...options, ...missing.map((v) => ({ value: v, color: hashColor(v) }))];
	}

	function toggleDone(opt: TagOption) {
		if (options.filter((o) => !!o.done === !!opt.done).length <= 1) return;
		const flipped = { ...opt, done: !opt.done };
		const rest = options.filter((o) => o.value !== opt.value);
		const firstDone = rest.findIndex((o) => o.done);
		rest.splice(flipped.done || firstDone < 0 ? rest.length : firstDone, 0, flipped);
		vf.config.options = rest;
		persist();
	}

	const DRAG_PX = 4;
	let listEl: HTMLDivElement | null = $state(null);
	let arm: { value: string; x: number; y: number } | null = null;
	let dragId: string | null = $state(null);
	let dragged = false;

	function armDrag(e: PointerEvent, opt: TagOption) {
		if (e.button !== 0 || query.trim() !== '' || renamingFor || confirmDeleteFor) return;
		if ((e.target as HTMLElement).closest('.more, input')) return;
		arm = { value: opt.value, x: e.clientX, y: e.clientY };
		window.addEventListener('pointermove', onDragMove);
		window.addEventListener('pointerup', onDragUp);
	}

	function onDragMove(e: PointerEvent) {
		if (!arm) return;
		if (!dragId) {
			if (Math.hypot(e.clientX - arm.x, e.clientY - arm.y) < DRAG_PX) return;
			dragId = arm.value;
		}
		const me = options.find((o) => o.value === dragId);
		if (!me || !listEl) return;
		const rows = Array.from(listEl.querySelectorAll<HTMLElement>('[data-opt]')).filter(
			(r) => r.dataset.opt !== dragId
		);
		let at = 0;
		for (const r of rows) {
			const b = r.getBoundingClientRect();
			if (e.clientY > b.top + b.height / 2) at++;
		}
		const rest = options.filter((o) => o.value !== dragId);
		rest.splice(at, 0, me);
		if (rest.some((o, i) => o !== options[i])) vf.config.options = rest;
	}

	function onDragUp() {
		if (dragId) {
			dragged = true;
			persist();
		}
		arm = null;
		dragId = null;
		window.removeEventListener('pointermove', onDragMove);
		window.removeEventListener('pointerup', onDragUp);
	}

	function swallowDragClick(e: MouseEvent) {
		if (!dragged) return;
		dragged = false;
		e.stopPropagation();
		e.preventDefault();
	}

	const selectedValues = $derived(
		multiple
			? Array.isArray(value)
				? (value as string[])
				: []
			: typeof value === 'string' && value
				? [value]
				: []
	);

	const filtered = $derived(
		query.trim() === ''
			? options
			: options.filter((o) => o.value.toLowerCase().includes(query.trim().toLowerCase()))
	);

	const exact = $derived(options.some((o) => o.value === query.trim()));

	// Navigable rows: each filtered option, plus a trailing "create" row when the query is mot found
	const showCreate = $derived(query.trim() !== '' && !exact);
	const navCount = $derived(filtered.length + (showCreate ? 1 : 0));
	let activeIndex = $state(0);

	function isSelected(v: string): boolean {
		return selectedValues.includes(v);
	}

	function nextColor(): number {
		const used = new Set(options.map((o) => o.color));
		for (let i = 0; i < 16; i++) if (!used.has(i)) return i;
		return options.length % 16;
	}

	function pick(v: string) {
		if (multiple) {
			const arr = [...selectedValues];
			const i = arr.indexOf(v);
			if (i >= 0) arr.splice(i, 1);
			else arr.push(v);
			onChange(arr);
			query = '';
		} else {
			onChange(v);
			open = false;
		}
	}

	function clearSelection() {
		onChange(multiple ? [] : null);
		if (!multiple) open = false;
	}

	function createAndPick() {
		const v = query.trim();
		if (!v) return;
		const existing = Array.isArray(vf.config.options) ? vf.config.options : [];
		if (!existing.some((o: TagOption) => o.value === v)) {
			vf.config.options = [
				...existing,
				{ value: v, color: nextColor(), ...(status ? { done: false } : {}) }
			];
			persist();
		}
		pick(v);
	}

	function setColor(optValue: string, color: number) {
		if (!Array.isArray(vf.config.options)) return;
		// Reassign (not in-place mutate) so the change propagates to the table,
		// which reads colors from field.config.options.
		vf.config.options = vf.config.options.map((o: TagOption) =>
			o.value === optValue ? { ...o, color } : o
		);
		persist();
	}

	function removeOption(optValue: string) {
		if (!Array.isArray(vf.config.options)) return;
		if (status) {
			// its notes move to the first option on the same side, so nothing flips done
			const opt = options.find((o) => o.value === optValue);
			const peers = options.filter((o) => o.value !== optValue && !!o.done === !!opt?.done);
			if (peers.length === 0) return;
			onRenameOption?.(optValue, peers[0].value);
		}
		vf.config.options = vf.config.options.filter((o: TagOption) => o.value !== optValue);
		persist();
		confirmDeleteFor = null;
		// Drop the value from the current selection if present
		if (selectedValues.includes(optValue)) {
			if (multiple) onChange(selectedValues.filter((v) => v !== optValue));
			else onChange(null);
		}
		if (!status) onRenameOption?.(optValue, null);
	}

	function position() {
		if (!anchor || !popEl) return;
		const a = anchor.getBoundingClientRect();
		const m = popEl.getBoundingClientRect();
		const margin = 4;
		let top = a.bottom + margin;
		let left = a.left;
		if (top + m.height > window.innerHeight - 8) top = Math.max(8, a.top - m.height - margin);
		if (left + m.width > window.innerWidth - 8) left = Math.max(8, a.right - m.width);
		pos = { top, left };
	}

	function onDocPointerDown(e: PointerEvent) {
		if (!open) return;
		const t = e.target as Node;
		if (popEl?.contains(t)) return;
		if (anchor?.contains(t)) return;
		if ((t as HTMLElement).closest?.('.ctx-menu')) return;
		open = false;
	}

	function activateIndex(i: number) {
		if (showCreate && i === filtered.length) {
			createAndPick();
		} else if (filtered[i]) {
			pick(filtered[i].value);
		}
	}

	function onKey(e: KeyboardEvent) {
		if (!open || contextMenu.open) return;
		if (e.key === 'Escape') {
			if (confirmDeleteFor) confirmDeleteFor = null;
			else open = false;
			e.preventDefault();
		} else if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) {
			e.preventDefault();
			if (navCount > 0) activeIndex = activeIndex < 0 ? 0 : (activeIndex + 1) % navCount;
		} else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) {
			e.preventDefault();
			if (navCount > 0)
				activeIndex = activeIndex < 0 ? navCount - 1 : (activeIndex - 1 + navCount) % navCount;
		} else if (e.key === 'Enter') {
			e.preventDefault();
			if (activeIndex >= 0 && activeIndex < navCount) activateIndex(activeIndex);
			else if (showCreate) createAndPick();
			else if (filtered.length > 0) pick(filtered[0].value);
		}
	}

	// Reset/clamp the active row as the filtered set changes
	$effect(() => {
		query;
		if (activeIndex >= navCount) activeIndex = navCount > 0 ? 0 : 0;
	});

	let wasOpen = false;
	$effect(() => {
		const isOpen = open;
		if (isOpen && !wasOpen) {
			wasOpen = true;
			untrack(() => {
				query = '';
				adoptSeenValues().catch(console.error);
			});
			queueMicrotask(() => {
				position();
				searchEl?.focus();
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
		if (!isOpen && wasOpen) wasOpen = false;
	});

	$effect(() => {
		query;
		if (open) queueMicrotask(position);
	});
</script>

{#if open}
	<div
		class="pop"
		use:returnFocus
		bind:this={popEl}
		style:top="{pos.top}px"
		style:left="{pos.left}px"
		role="menu"
		tabindex="-1"
	>
		<div class="search-row">
			<input
				class="search-input"
				type="text"
				bind:value={query}
				bind:this={searchEl}
				placeholder="Search or create…"
			/>
		</div>
		<div
			class="list"
			class:dragging={!!dragId}
			bind:this={listEl}
			onmouseleave={() => (activeIndex = -1)}
			onclickcapture={swallowDragClick}
			role="presentation"
		>
			{#each filtered as opt, i (opt.value)}
				<div
					class="opt-row"
					class:active={i === activeIndex}
					class:confirming={confirmDeleteFor === opt.value}
					class:dragging={dragId === opt.value}
					data-opt={opt.value}
					onmouseenter={() => (activeIndex = i)}
					onpointerdown={(e) => armDrag(e, opt)}
					use:ctxMenu={() => rowMenu(opt)}
					role="presentation"
				>
					{#if renamingFor === opt.value}
						<span class="opt">
							<span class="pill grow tag-c{opt.color}" data-value={renameDraft}>
								<input
									class="rename-input"
									bind:this={renameInput}
									bind:value={renameDraft}
									onkeydown={(e) => {
										e.stopPropagation();
										if (e.key === 'Enter') {
											e.preventDefault();
											commitRename(opt.value);
										} else if (e.key === 'Escape') {
											e.preventDefault();
											renamingFor = null;
										}
									}}
									onblur={() => commitRename(opt.value)}
								/>
							</span>
						</span>
					{:else}
						<button class="opt" type="button" tabindex="-1" onclick={() => pick(opt.value)}>
							{#if status}
								<span class="status-opt">
									<StatusIcon kind={statusKind(vf, opt.value)} color={opt.color} size={14} />
									<span>{opt.value}</span>
								</span>
							{:else}
								<span class="pill tag-c{opt.color}">{opt.value}</span>
							{/if}
							<span class="opt-check" class:shown={isSelected(opt.value)}>
								<Check size={13} strokeWidth={2} />
							</span>
						</button>
					{/if}
					{#if confirmDeleteFor === opt.value}
						<button
							class="opt-icon"
							type="button"
							tabindex="-1"
							aria-label="Cancel delete"
							onclick={(e) => {
								e.stopPropagation();
								confirmDeleteFor = null;
							}}
						>
							<ArrowLeft size={14} strokeWidth={2} />
						</button>
						<button
							class="confirm-btn"
							type="button"
							tabindex="-1"
							onclick={(e) => {
								e.stopPropagation();
								removeOption(opt.value);
							}}
						>
							{deleteUses ? `Remove from ${deleteUses}` : 'Confirm'}
						</button>
					{:else}
						<button
							class="opt-icon more"
							type="button"
							tabindex="-1"
							aria-label="More"
							onclick={(e) => openRowMenu(e, opt)}
						>
							<EllipsisVertical size={13} strokeWidth={1.75} />
						</button>
					{/if}
				</div>
			{/each}

			{#if showCreate}
				<button
					class="opt create"
					class:active={activeIndex === filtered.length}
					type="button"
					tabindex="-1"
					onclick={createAndPick}
					onmouseenter={() => (activeIndex = filtered.length)}
				>
					<Plus size={13} strokeWidth={1.75} />
					<span class="create-label">Create</span>
					<span class="pill tag-c{nextColor()}">{query.trim()}</span>
				</button>
			{:else if filtered.length === 0}
				<div class="empty">No options</div>
			{/if}
		</div>
		{#if selectedValues.length > 0}
			<button class="clear-row" type="button" tabindex="-1" onclick={clearSelection}>
				<X size={13} strokeWidth={2} />
				<span>Clear</span>
			</button>
		{/if}
	</div>
{/if}

<style>
	.pop {
		position: fixed;
		z-index: 1000;
		min-width: 200px;
		max-width: 320px;
		background: var(--color-bg);
		border: 1px solid var(--color-border);
		border-radius: 8px;
		box-shadow: var(--menu-shadow);
		padding: 4px;
		font-family: var(--font-ui);
		font-size: 13px;
		color: var(--color-text-primary);
		max-height: 360px;
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}

	.search-row {
		margin: -4px -4px 4px;
		padding: 8px 12px;
		border-bottom: 1px solid var(--menu-search-divider);
	}

	.search-input {
		width: 100%;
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

	.opt-row {
		display: flex;
		align-items: center;
		gap: 4px;
		position: relative;
		padding-right: 4px;
		border-radius: 5px;
	}

	.opt-row.active {
		background: var(--menu-item-hover);
	}

	.opt-row.dragging {
		opacity: 0.5;
	}

	.list.dragging,
	.list.dragging * {
		cursor: grabbing;
		user-select: none;
	}

	.opt-row.confirming .pill {
		text-decoration: line-through;
		opacity: 0.6;
	}

	.confirm-btn {
		flex-shrink: 0;
		align-self: center;
		height: 24px;
		padding: 0 10px;
		border: 0;
		border-radius: 5px;
		background: var(--error-bg);
		color: var(--error-fg);
		font: inherit;
		font-size: 12px;
		font-weight: 500;
		cursor: pointer;
		transition: background-color 120ms ease;
	}

	.confirm-btn:hover {
		background: var(--error-a18);
	}

	/* the chip becomes the field: a hidden copy of the draft sizes it, so nothing else moves */
	.pill.grow {
		position: relative;
		overflow: visible;
	}

	.pill.grow::after {
		content: attr(data-value) ' ';
		visibility: hidden;
		white-space: pre;
	}

	.rename-input {
		position: absolute;
		inset: 0;
		width: 100%;
		padding: 1px 8px;
		border: 0;
		background: transparent;
		font: inherit;
		color: inherit;
		outline: none;
	}

	.status-opt {
		display: inline-flex;
		align-items: center;
		gap: 8px;
	}

	.opt {
		display: flex;
		align-items: center;
		gap: 8px;
		flex: 1;
		min-width: 0;
		padding: 5px 8px;
		border: 0;
		background: transparent;
		border-radius: 5px;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.opt-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		align-self: center;
		width: 24px;
		height: 24px;
		border: 0;
		background: transparent;
		border-radius: 5px;
		color: var(--color-ui-muted);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.opt-icon:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.opt-row .more {
		opacity: 0;
	}

	.opt-row.active .more,
	.opt-row:hover .more {
		opacity: 1;
	}

	.clear-row {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		margin-top: 4px;
		padding: 7px 10px;
		border: 0;
		border-top: 1px solid var(--menu-search-divider);
		background: transparent;
		font: inherit;
		font-size: 12px;
		color: var(--color-ui-muted);
		cursor: pointer;
		transition: color 120ms ease;
	}

	.clear-row:hover {
		color: var(--color-text-primary);
	}

	.clear-row :global(svg) {
		flex-shrink: 0;
	}

	.opt.create:hover,
	.opt.create.active {
		background: var(--menu-item-hover);
	}

	.opt-check {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 20px;
		flex-shrink: 0;
		color: var(--color-accent);
		visibility: hidden;
	}

	.opt-check.shown {
		visibility: visible;
	}

	.create .create-label {
		color: var(--color-ui-muted);
		margin-left: 0;
	}

	.create :global(svg) {
		margin-left: 0;
		color: var(--color-ui-muted);
	}

	.pill {
		display: inline-flex;
		align-items: center;
		max-width: 200px;
		padding: 1px 8px;
		border-radius: 4px;
		font-size: 11px;
		line-height: 1.55;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		background: hsl(var(--tag-h, 0) var(--tag-s, 0%) var(--tag-bg-l, 90%));
		color: hsl(var(--tag-h, 0) var(--tag-s, 0%) var(--tag-fg-l, 30%));
	}

	.empty {
		padding: 8px 10px;
		color: var(--color-ui-muted);
		font-size: 12px;
	}
</style>
