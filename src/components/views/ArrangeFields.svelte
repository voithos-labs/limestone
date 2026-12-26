<script module lang="ts">
	import { modal } from '#lib/focus.js';
	import type { MenuEntry } from '#lib/overlays.svelte.js';
	import type { ViewFace } from '#lib/models/View.svelte.js';

	export type FaceSetting =
		| {
				label: string;
				value: string;
				items: MenuEntry[];
				selected: string[];
				multiple?: boolean;
				pick: (value: string) => void;
		  }
		| { label: string; on: boolean; set: (on: boolean) => void };

	export const arrangesFields = (face: ViewFace) =>
		face.type === 'list' || face.type === 'kanban' || face.type === 'masonry';
</script>

<script lang="ts">
	import { tick, untrack } from 'svelte';
	import {
		Check,
		ChevronDown,
		CircleSlash,
		Hash,
		Plus,
		Pencil,
		SlidersHorizontal,
		Trash2,
		Triangle
	} from '@lucide/svelte';
	import type View from '#lib/models/View.svelte.js';
	import type { ViewField, ViewFieldType } from '#lib/models/View.svelte.js';
	import {
		isStatusField,
		BUILTIN_UNITS,
		CREATABLE_FIELD_TYPES,
		isBuiltinField,
		isDerived,
		isLockedField
	} from '#lib/models/View.svelte.js';
	import { fieldLabel } from '#lib/views/fieldValue.js';
	import { getFieldIcon } from '#lib/views/filterDisplay.js';
	import StatusIcon from './StatusIcon.svelte';
	import { listInlineByDefault, listPrefixed } from '#lib/views/fieldValue.js';
	import { clickAway, ctxMenu, type CtxEntry } from '#lib/overlays.svelte.js';
	import Menu from '../ui/Menu.svelte';
	import Toggle from '../ui/Toggle.svelte';
	import { nameGuard } from '#lib/util/paths.js';

	// Arranging and managing a list's fields in one place: drag chips between the lanes of a
	// schematic row (or card), right-click one to rename or delete it, add a new one below
	let {
		open = $bindable(false),
		view,
		face,
		title = 'Arrange fields',
		settings = [],
		canManage = false,
		onAddField,
		onRename,
		onDelete
	}: {
		open: boolean;
		view: View;
		face: ViewFace;
		title?: string;
		settings?: FaceSetting[];
		canManage?: boolean; // a saved unit view owns its fields; anything else only arranges
		onAddField?: (type: ViewFieldType) => ViewField;
		onRename?: (fieldId: string, name: string) => void;
		onDelete?: (fieldId: string) => void;
	} = $props();

	// every face that draws NoteCards arranges them as a card
	const cards = $derived(
		face.config.layout === 'grid' || face.type === 'kanban' || face.type === 'masonry'
	);

	const arranges = $derived(arrangesFields(face));

	type Lane = 'check' | 'left' | 'right' | 'hidden';
	type Model = { check: string | null; left: string[]; right: string[]; hidden: string[] };

	const fieldsById = $derived(new Map(view.fields.map((f) => [f.id, f])));
	const titleId = $derived(view.fields.find((f) => f.type === 'title')?.id);

	// the face's current arrangement, read the same way the list reads it
	function fromFace(): Model {
		const shown = face.display_field_ids
			.map((id) => fieldsById.get(id))
			.filter((f): f is ViewField => !!f && f.type !== 'title');
		const check =
			shown[0] && (shown[0].type === 'boolean' || isStatusField(shown[0])) ? shown[0].id : null;
		const rest = check ? shown.slice(1) : shown;
		const rightIds = face.config.right as string[] | undefined;
		const isRight = (f: ViewField) =>
			rightIds ? rightIds.includes(f.id) : !listInlineByDefault(f.type);
		const shownSet = new Set(shown.map((f) => f.id));
		// a card stacks its fields in display order, so it has one lane; the row's right-hand
		// membership rides along untouched for when the face is drawn as rows again
		return {
			check,
			left: (cards ? rest : rest.filter((f) => !isRight(f))).map((f) => f.id),
			right: cards ? [] : rest.filter(isRight).map((f) => f.id),
			hidden: view.fields.filter((f) => f.type !== 'title' && !shownSet.has(f.id)).map((f) => f.id)
		};
	}

	let model: Model = $state({ check: null, left: [], right: [], hidden: [] });

	function apply(m: Model) {
		face.display_field_ids = [
			...(titleId && face.display_field_ids.includes(titleId) ? [titleId] : []),
			...(m.check ? [m.check] : []),
			...m.left,
			...m.right
		];
		if (!cards) face.config.right = [...m.right];
	}

	// ── Drag ───────────────────────────────────────────────────────────────────
	const DRAG_PX = 4;
	let popEl: HTMLDivElement | null = $state(null);
	let arm: { id: string; x: number; y: number } | null = null;
	let dragId: string | null = $state(null);
	let ghost: { x: number; y: number } = $state({ x: 0, y: 0 });
	let overLane: Lane | null = $state(null);
	let rejected = $state(false);

	const dragField = $derived(dragId ? fieldsById.get(dragId) : undefined);

	function laneOf(id: string, m: Model): Lane {
		if (m.check === id) return 'check';
		if (m.left.includes(id)) return 'left';
		if (m.right.includes(id)) return 'right';
		return 'hidden';
	}

	function without(m: Model, id: string): Model {
		return {
			check: m.check === id ? null : m.check,
			left: m.left.filter((x) => x !== id),
			right: m.right.filter((x) => x !== id),
			hidden: m.hidden.filter((x) => x !== id)
		};
	}

	function armDrag(e: PointerEvent, id: string) {
		if (e.button !== 0 || !arranges) return;
		arm = { id, x: e.clientX, y: e.clientY };
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		window.addEventListener('keydown', onKey, true);
	}

	function laneAt(x: number, y: number): Lane | null {
		if (!popEl) return null;
		for (const lane of ['check', 'left', 'right', 'hidden'] as Lane[]) {
			for (const el of popEl.querySelectorAll<HTMLElement>(`[data-lane="${lane}"]`)) {
				const r = el.getBoundingClientRect();
				if (x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 6 && y <= r.bottom + 6) return lane;
			}
		}
		return null;
	}

	// where in a lane the pointer would insert, by chip midpoints: along x in a row's lane,
	// along y in a card's stack
	function indexAt(lane: Lane, x: number, y: number, exclude: string): number {
		if (!popEl) return 0;
		const chips = Array.from(
			popEl.querySelectorAll<HTMLElement>(`[data-lane="${lane}"] [data-id]`)
		).filter((c) => c.dataset.id !== exclude);
		const stacked = cards && lane === 'left';
		let i = 0;
		for (const c of chips) {
			const r = c.getBoundingClientRect();
			if (stacked ? y > r.top + r.height / 2 : x > r.left + r.width / 2) i++;
		}
		return i;
	}

	function onMove(e: PointerEvent) {
		if (!arm) return;
		if (!dragId) {
			if (Math.hypot(e.clientX - arm.x, e.clientY - arm.y) < DRAG_PX) return;
			dragId = arm.id;
		}
		ghost = { x: e.clientX, y: e.clientY };
		const lane = laneAt(e.clientX, e.clientY);
		overLane = lane;
		if (!lane || !dragField) return;
		if (lane === 'check' && dragField.type !== 'boolean' && !isStatusField(dragField)) {
			rejected = true;
			return;
		}
		rejected = false;
		const id = dragId;
		const base = without(model, id);
		const next: Model = {
			...base,
			left: [...base.left],
			right: [...base.right],
			hidden: [...base.hidden]
		};
		if (lane === 'check') {
			// whatever held the slot is replaced, not moved: it goes back among the hidden
			if (base.check && base.check !== id) next.hidden.unshift(base.check);
			next.check = id;
		} else {
			next[lane].splice(indexAt(lane, e.clientX, e.clientY, id), 0, id);
		}
		model = next;
	}

	function onUp() {
		if (dragId) apply(model);
		cleanup();
	}

	function onKey(e: KeyboardEvent) {
		if (e.key === 'Escape' && dragId) {
			e.stopPropagation();
			e.preventDefault();
			model = fromFace();
			cleanup();
		}
	}

	function cleanup() {
		arm = null;
		dragId = null;
		overLane = null;
		rejected = false;
		window.removeEventListener('pointermove', onMove);
		window.removeEventListener('pointerup', onUp);
		window.removeEventListener('keydown', onKey, true);
	}

	// ── Dialog plumbing ────────────────────────────────────────────────────────
	function onDocKey(e: KeyboardEvent) {
		if (e.key !== 'Escape' || dragId || document.querySelector('.menu, .ctx-menu')) return;
		open = false;
	}

	$effect(() => {
		if (!open) return;
		void [face, face.type];
		untrack(() => (model = fromFace()));
		menuFor = null;
		document.addEventListener('keydown', onDocKey);
		return () => {
			document.removeEventListener('keydown', onDocKey);
			cleanup();
		};
	});

	const checkField = $derived(model.check ? fieldsById.get(model.check) : undefined);
	const fieldsIn = (ids: string[]) =>
		ids.map((id) => fieldsById.get(id)).filter((f): f is ViewField => !!f);
	const hiddenNote = $derived(
		arranges ? fieldsIn(model.hidden).filter((f) => isDerived(f.type) && !isBuiltinField(f)) : []
	);
	const hiddenOwn = $derived(
		arranges
			? fieldsIn(model.hidden).filter((f) => !isLockedField(f))
			: view.fields.filter((f) => f.type !== 'title' && !isLockedField(f))
	);
	const hiddenBuiltin = $derived(
		!arranges
			? []
			: Object.values(BUILTIN_UNITS)
					.map((u) => ({
						name: u.unit.replace(/^tag:/, ''),
						fields: fieldsIn(model.hidden).filter((f) => isBuiltinField(f) && f.unit === u.unit)
					}))
					.filter((g) => g.fields.length > 0)
	);
	const unitOf = (f: ViewField) => (f.unit ?? '').replace(/^tag:/, '');

	let menuFor: string | null = $state(null);
	let menuEl: HTMLElement | null = $state(null);
	const menuSetting = $derived(
		settings.filter((s) => 'items' in s).find((s) => s.label === menuFor)
	);

	// ── Manage: rename in place, delete with a second click, add from a type list ─────
	let renamingId: string | null = $state(null);
	let renameDraft = $state('');
	let confirmId: string | null = $state(null);
	let addOpen = $state(false);
	let addEl: HTMLButtonElement | null = $state(null);
	const addItems = CREATABLE_FIELD_TYPES.map((t) => ({
		value: t,
		label: t.charAt(0).toUpperCase() + t.slice(1),
		icon: getFieldIcon(t)
	}));

	function setDefault(f: ViewField, value: string | null) {
		if (value === null) delete f.config.default;
		else f.config.default = f.type === 'multiselect' ? [value] : value;
	}

	function defaultEntries(f: ViewField): CtxEntry[] {
		const options = (f.config?.options ?? []) as { value: string; color: number }[];
		const set = f.config?.default;
		const current = (Array.isArray(set) ? set[0] : set) ?? null;
		return [
			{
				label: 'None',
				icon: CircleSlash,
				checked: current === null,
				action: () => setDefault(f, null)
			},
			...options.map((o) => ({
				label: o.value,
				pill: o.color,
				checked: current === o.value,
				action: () => setDefault(f, o.value)
			}))
		];
	}

	function chipMenu(f: ViewField): CtxEntry[] {
		if (!canManage || isLockedField(f)) return [];
		return [
			{ label: 'Rename', icon: Pencil, action: () => startRename(f) },
			...(f.type === 'select' || f.type === 'multiselect'
				? [{ label: 'Default value', icon: Triangle, children: defaultEntries(f) }]
				: []),
			{ label: 'Delete', icon: Trash2, danger: true, action: () => (confirmId = f.id) }
		];
	}

	function startRename(f: ViewField) {
		confirmId = null;
		renamingId = f.id;
		renameDraft = f.name;
	}

	function commitRename() {
		const id = renamingId;
		renamingId = null;
		if (id && renameDraft.trim()) onRename?.(id, renameDraft.trim());
	}

	function renameKey(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			e.preventDefault();
			commitRename();
		} else if (e.key === 'Escape') {
			e.preventDefault();
			renamingId = null;
		}
	}

	function focusSelect(node: HTMLInputElement) {
		node.focus();
		node.select();
	}

	function deleteConfirmed(f: ViewField) {
		confirmId = null;
		model = without(model, f.id);
		apply(model);
		onDelete?.(f.id);
	}

	async function addField(type: string) {
		addOpen = false;
		const f = onAddField?.(type as ViewFieldType);
		if (!f) return;
		await tick();
		model = fromFace();
		startRename(f);
	}
</script>

{#snippet chip(f: ViewField, lane: Lane)}
	{@const Icon = getFieldIcon(f.type)}
	{@const pill = f.type === 'tags' || f.type === 'select' || f.type === 'multiselect'}
	{@const labelled = lane === 'right' && listPrefixed(f.type)}
	{#if confirmId === f.id}
		<button
			class="chip confirm"
			type="button"
			data-id={f.id}
			onclick={(e) => {
				e.stopPropagation();
				deleteConfirmed(f);
			}}
		>
			<Trash2 size={11} strokeWidth={2} />
			<span>delete {fieldLabel(f)}?</span>
		</button>
	{:else}
		<span
			class="chip"
			class:pill
			class:labelled
			class:bare={lane === 'right' && !listPrefixed(f.type)}
			class:ghosted={lane === 'hidden'}
			class:dragging={dragId === f.id}
			class:managed={canManage && !isLockedField(f)}
			class:still={!arranges}
			title={isBuiltinField(f) ? `${unitOf(f)}: ${fieldLabel(f)}` : undefined}
			data-id={f.id}
			role="presentation"
			use:ctxMenu={() => chipMenu(f)}
			onpointerdown={(e) => {
				if (renamingId !== f.id) armDrag(e, f.id);
			}}
			ondblclick={() => {
				if (canManage && !isLockedField(f)) startRename(f);
			}}
		>
			{#if f.type === 'tags'}
				<Hash size={11} strokeWidth={2} />
			{:else if lane === 'hidden' || pill || (labelled && isDerived(f.type))}
				<Icon size={12} strokeWidth={1.75} />
			{/if}
			{#if renamingId === f.id}
				<span class="rename">
					<span class="rename-ghost">{renameDraft || ' '}</span>
					<input
						class="rename-input"
						bind:value={renameDraft}
						use:focusSelect
						use:nameGuard={'ident'}
						onblur={commitRename}
						onkeydown={renameKey}
						onpointerdown={(e) => e.stopPropagation()}
						spellcheck="false"
					/>
				</span>
			{:else}
				<span>{fieldLabel(f)}</span>
			{/if}
			{#if labelled && f.type === 'boolean'}<span class="box"
				></span>{:else if labelled && isStatusField(f)}<StatusIcon
					kind="doing"
					color={4}
					size={12}
				/>{/if}
		</span>
	{/if}
{/snippet}

{#if open}
	<div
		class="overlay dialog-layer"
		role="presentation"
		onclick={(e) => {
			if (!dragId) clickAway(() => (open = false))(e);
		}}
	>
		<div
			class="dialog"
			class:dragging={!!dragId}
			bind:this={popEl}
			use:modal
			role="dialog"
			tabindex="-1"
			onclick={(e) => e.stopPropagation()}
		>
			<h3 class="title-h">
				<SlidersHorizontal size={16} strokeWidth={1.75} />
				<span>{title}</span>
			</h3>

			<div class="top" class:split={arranges && cards}>
				{#if arranges}
					<div
						class="mock"
						class:card={cards}
						onclick={() => (confirmId = null)}
						role="presentation"
					>
						{#if cards}
							<div class="card-head">
								{@render checkSlot()}
								<span class="title">Title</span>
							</div>
							{#if !face.config.no_preview}
								<div class="card-preview">
									<span></span><span></span><span class="short"></span>
								</div>
							{/if}
							<div class="card-foot">
								<div class="lane stack" class:over={overLane === 'left'} data-lane="left">
									{#each fieldsIn(model.left) as f (f.id)}
										{@render chip(f, 'left')}
									{/each}
								</div>
							</div>
						{:else}
							{@render checkSlot()}
							<span class="title">Title</span>
							<div class="lane left" class:over={overLane === 'left'} data-lane="left">
								{#each fieldsIn(model.left) as f (f.id)}
									{@render chip(f, 'left')}
								{/each}
							</div>
							<div class="lane right" class:over={overLane === 'right'} data-lane="right">
								{#each fieldsIn(model.right) as f (f.id)}
									{@render chip(f, 'right')}
								{/each}
							</div>
						{/if}
					</div>
				{/if}

				{#if arranges && !cards}
					<div class="legend">
						<span class="lg check"></span>
						<span class="lg title">Title</span>
						<span class="lg left">after title</span>
						<span class="lg right">right side</span>
					</div>
				{/if}

				{#if settings.length > 0 || (arranges && cards)}
					{#if !(arranges && cards)}<div class="rule"></div>{/if}
					<div class="settings">
						{#each settings as s (s.label)}
							{#if 'items' in s}
								<button
									class="opt"
									type="button"
									onclick={(e) => {
										const same = menuFor === s.label;
										menuEl = e.currentTarget.querySelector('.opt-value');
										menuFor = same ? null : s.label;
									}}
								>
									<span>{s.label}</span>
									<span class="opt-value">
										<span>{s.value}</span>
										<ChevronDown size={13} strokeWidth={2} />
									</span>
								</button>
							{:else}
								<label class="opt">
									<span>{s.label}</span>
									<Toggle bind:checked={() => s.on, s.set} />
								</label>
							{/if}
						{/each}
						{#if arranges && cards}
							<label class="opt">
								<span>Preview contents</span>
								<Toggle
									bind:checked={
										() => !face.config.no_preview,
										(v) => (face.config.no_preview = v ? undefined : true)
									}
								/>
							</label>
						{/if}
					</div>
				{/if}
			</div>

			{#snippet checkSlot()}
				<div
					class="slot check"
					class:over={overLane === 'check' && !rejected}
					class:rejected={overLane === 'check' && rejected}
					data-lane="check"
				>
					{#if checkField}
						<span
							class="chip checkbox"
							class:dragging={dragId === checkField.id}
							data-id={checkField.id}
							title={fieldLabel(checkField)}
							role="presentation"
							onpointerdown={(e) => armDrag(e, checkField.id)}
						>
							{#if isStatusField(checkField)}
								<StatusIcon kind="doing" color={4} size={14} />
							{:else}
								<span class="box"><Check size={10} strokeWidth={3} /></span>
							{/if}
						</span>
					{:else}
						<span class="box empty"></span>
					{/if}
				</div>
			{/snippet}

			{#if arranges || canManage}
				{#if arranges || settings.length > 0}<div class="rule"></div>{/if}
				<div class="shelf" class:over={overLane === 'hidden'} data-lane="hidden">
					{#if hiddenNote.length > 0}
						<div class="group">
							<span class="unit">note</span>
							<div class="chips">
								{#each hiddenNote as f (f.id)}
									{@render chip(f, 'hidden')}
								{/each}
							</div>
						</div>
					{/if}
					{#if hiddenOwn.length > 0 || canManage}<div class="group">
							<span class="unit">project</span>
							<div class="chips">
								{#each hiddenOwn as f (f.id)}
									{@render chip(f, 'hidden')}
								{/each}
								{#if canManage}
									<button
										class="add"
										type="button"
										bind:this={addEl}
										onclick={(e) => {
											e.stopPropagation();
											addOpen = !addOpen;
										}}
									>
										<Plus size={12} strokeWidth={2} />
										<span>New field</span>
									</button>
								{/if}
							</div>
						</div>{/if}
					{#each hiddenBuiltin as g (g.name)}
						<div class="group">
							<span class="unit">{g.name}</span>
							<div class="chips">
								{#each g.fields as f (f.id)}
									{@render chip(f, 'hidden')}
								{/each}
							</div>
						</div>
					{/each}
					{#if arranges}
						<span class="shelf-label" class:bad={overLane === 'check' && rejected}>
							{#if overLane === 'check' && rejected}
								Only a checkbox or the status can go there
							{:else}
								Drag fields onto the {cards ? 'card' : 'row'}
							{/if}
						</span>
					{/if}
				</div>
			{/if}
		</div>
	</div>

	<Menu
		bind:open={() => !!menuSetting, (v) => !v && (menuFor = null)}
		anchor={menuEl}
		items={menuSetting?.items ?? []}
		multiple={menuSetting?.multiple}
		selectedValues={menuSetting?.selected ?? []}
		onSelect={(v) => {
			const s = menuSetting;
			if (!s?.multiple) menuFor = null;
			s?.pick(v);
		}}
		minWidth={170}
	/>

	<Menu bind:open={addOpen} anchor={addEl} items={addItems} onSelect={addField} minWidth={160} />

	{#if dragField}
		<div class="ghost" style:top="{ghost.y}px" style:left="{ghost.x}px">
			{@render chip(dragField, laneOf(dragField.id, model))}
		</div>
	{/if}
{/if}

<style>
	.overlay {
		z-index: 900;
	}

	.dialog {
		--w: min(560px, 100vw - 32px);
		max-height: calc(100% - 32px);
		padding: 20px;
		overflow-y: auto;
		font-size: 13px;
		color: var(--color-text-primary);
		user-select: none;
	}

	.dialog.dragging,
	.dialog.dragging * {
		cursor: grabbing;
	}

	.title-h {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 0 0 16px;
		font-size: 15px;
		font-weight: 600;
		letter-spacing: -0.01em;
	}

	.title-h :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.title-h span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* the schematic row: a real list row, just labelled */
	.mock {
		display: flex;
		align-items: center;
		gap: 12px;
		height: 44px;
		padding: 0 10px;
		border-radius: 8px;
		background: var(--row-hover-bg, rgba(127, 127, 127, 0.06));
	}

	.slot,
	.lane {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 28px;
		border: 1px dashed transparent;
		border-radius: 7px;
		transition:
			border-color 100ms ease,
			background-color 100ms ease;
	}

	.slot.check {
		width: 28px;
		height: 28px;
		justify-content: center;
		flex: 0 0 auto;
	}

	/* each lane is a whole half of the row, so there's a lot to aim at */
	.lane {
		flex: 1 1 0;
		min-width: 0;
		padding: 0 6px;
	}

	.lane.right {
		justify-content: flex-end;
	}

	.dialog.dragging .slot,
	.dialog.dragging .lane,
	.dialog.dragging .shelf {
		border-color: var(--color-border);
	}

	.slot.over,
	.lane.over,
	.shelf.over {
		border-color: var(--color-accent) !important;
		background: var(--accent-a9);
	}

	.slot.rejected {
		border-color: var(--error-fg) !important;
		background: var(--error-bg);
	}

	.title {
		flex: 0 0 auto;
		font-size: 14px;
		letter-spacing: -0.005em;
	}

	/* the card variant: the tile as the faces draw it, head, a preview and the fields stacked */
	.mock.card {
		flex: 0 0 240px;
		flex-direction: column;
		align-items: stretch;
		gap: 8px;
		height: auto;
		padding: 12px 16px;
		border-radius: 10px;
		background: var(--chip-bg);
	}

	.card-head .slot.check {
		justify-content: flex-start;
		margin-left: -6px;
		padding: 0 5px;
	}

	.card-head {
		display: flex;
		align-items: center;
		gap: 4px;
	}

	.card-preview {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 2px 0;
	}

	.card-preview span {
		height: 7px;
		border-radius: 4px;
		background: rgb(var(--color-text-primary-rgb) / 0.12);
	}

	.card-preview .short {
		width: 55%;
	}

	.card-foot {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 5px;
	}

	.lane.stack {
		flex: 0 0 auto;
		flex-direction: column;
		align-items: flex-start;
		justify-content: flex-start;
		gap: 5px;
		min-height: 36px;
		margin: 0 -6px;
		padding: 4px 5px;
	}

	.chip.managed {
		cursor: grab;
	}

	.chip.confirm {
		gap: 5px;
		border: none;
		background: var(--error-bg);
		color: var(--error-fg);
		font: inherit;
		font-size: 12px;
		cursor: pointer;
	}

	.rename {
		position: relative;
		display: inline-grid;
	}

	.rename-ghost {
		visibility: hidden;
		white-space: pre;
		grid-area: 1 / 1;
	}

	.rename-input {
		grid-area: 1 / 1;
		width: 0;
		min-width: 100%;
		padding: 0;
		border: none;
		background: transparent;
		font: inherit;
		color: inherit;
		outline: none;
	}

	.add {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: 22px;
		padding: 0 8px 0 6px;
		border: 0;
		border-radius: 6px;
		background: var(--chip-bg);
		font: inherit;
		font-size: 12px;
		color: var(--color-ui-muted);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.add:hover {
		color: var(--color-text-primary);
		background: var(--chip-bg-hover);
	}

	/* chips drawn as the list draws them */
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: 22px;
		padding: 0 8px;
		border-radius: 6px;
		background: var(--chip-bg);
		font-size: 12px;
		color: var(--color-text-secondary);
		white-space: nowrap;
		cursor: grab;
		transition:
			opacity 100ms ease,
			transform 100ms ease;
	}

	.chip.pill {
		border-radius: 999px;
		padding: 0 9px 0 7px;
	}

	.chip.bare {
		background: transparent;
		padding: 0;
		color: var(--color-ui-muted);
	}

	.chip.ghosted {
		opacity: 0.85;
	}

	.chip.still {
		cursor: default;
	}

	.chip.dragging {
		opacity: 0.25;
	}

	.chip.checkbox {
		padding: 0;
		background: transparent;
	}

	.box {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 14px;
		height: 14px;
		border: 1.5px solid var(--color-ui-muted);
		border-radius: 4px;
		color: transparent;
	}

	.chip.checkbox .box {
		width: 18px;
		height: 18px;
		border-radius: 5px;
	}

	.box.empty {
		width: 18px;
		height: 18px;
		border-radius: 5px;
		opacity: 0.35;
	}

	.legend {
		display: flex;
		gap: 12px;
		margin: 6px 0 0;
		padding: 0 10px;
		font-size: 11px;
		color: var(--color-ui-muted);
	}

	.lg.check {
		width: 28px;
		text-align: center;
		flex: 0 0 auto;
	}

	.lg.title {
		font-size: 14px;
		letter-spacing: -0.005em;
		visibility: hidden;
		height: 0;
	}

	.lg.left {
		padding-left: 7px;
	}

	.lg.left,
	.lg.right {
		flex: 1 1 0;
	}

	.lg.right {
		text-align: right;
		padding-right: 7px;
	}

	.top.split {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		gap: 12px 28px;
	}

	.settings {
		flex: 1 1 200px;
		min-width: 0;
	}

	.rule + .settings {
		margin: 7px 0 -9px;
	}

	.split .settings {
		margin-top: 9px;
	}

	.opt {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		width: calc(100% + 20px);
		height: 34px;
		margin: 0 -10px;
		padding: 0 10px;
		border: none;
		border-radius: 6px;
		background: transparent;
		font: inherit;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}

	.opt:hover,
	.opt:focus-visible {
		background: var(--menu-item-hover);
		outline: none;
	}

	.opt-value {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-width: 0;
		color: var(--color-ui-muted);
	}

	.opt-value span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.rule {
		height: 1px;
		margin: 16px 0 0;
		background: var(--chip-divider);
	}

	.top > .rule:first-child {
		margin-top: 0;
	}

	.shelf {
		display: flex;
		flex-direction: column;
		gap: 10px;
		margin: 7px -10px -10px;
		padding: 8px 9px;
		border: 1px dashed transparent;
		border-radius: 8px;
		transition:
			border-color 100ms ease,
			background-color 100ms ease;
	}

	.group {
		display: flex;
		align-items: flex-start;
	}

	.unit {
		flex: 0 0 84px;
		font-size: 12px;
		line-height: 22px;
		color: var(--color-ui-muted);
	}

	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		min-width: 0;
	}

	.shelf-label {
		padding: 4px 0;
		font-size: 12px;
		line-height: 16px;
		text-align: center;
		color: var(--color-ui-muted);
	}

	.shelf-label.bad {
		color: var(--error-fg);
	}

	.ghost {
		position: fixed;
		z-index: 901;
		pointer-events: none;
		transform: translate(-50%, -50%) rotate(-2deg) scale(1.05);
		filter: drop-shadow(0 4px 10px rgba(0, 0, 0, 0.25));
	}

	.ghost .chip {
		opacity: 1;
		cursor: grabbing;
	}
</style>
