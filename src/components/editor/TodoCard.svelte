<script lang="ts">
	import { reportError } from '#lib/overlays.svelte.js';
	import {
		Check,
		Calendar,
		CalendarClock,
		CalendarX,
		CircleDashed,
		Repeat,
		SquareMinus,
		UserRound,
		Sun
	} from '@lucide/svelte';
	import View from '#lib/models/View.svelte.js';
	import type { MemberRow, ViewField } from '#lib/models/View.svelte.js';
	import { describeBulkFailure } from '#lib/models/View.svelte.js';
	import type Doc from '#lib/models/Doc.js';
	import { rawStatefulValue, withStatefulValue } from '#lib/views/fieldValue.js';
	import { repeatLabel } from '#lib/views/repeat.js';
	import { planTurn, repeatStart, runTurn } from '#lib/views/repeating.js';
	import { formatDateCompact } from '#lib/views/dateFormat.js';
	import {
		dueState,
		isTodoDone,
		repeatDay,
		repeatOf,
		statusColor,
		statusIsDone,
		statusKind,
		statusOf,
		statusOptions
	} from '#lib/views/fieldValue.js';
	import { isoDay, addDays, startOfDay } from '#lib/views/journalDays.svelte.js';
	import { toasts, mark, contextMenu, ctxMenu, type CtxEntry } from '#lib/overlays.svelte.js';
	import StatusIcon from '../views/StatusIcon.svelte';
	import Avatar from '../ui/Avatar.svelte';
	import { readPerson } from '#lib/views/people.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import { repeatEntries } from '#lib/views/repeatMenu.svelte.js';
	import { scheduleEntries } from '#lib/views/scheduleMenu.js';
	import CellEditor from '../views/editors/CellEditor.svelte';
	import { tagIcon } from '#lib/views/filterDisplay.js';

	// A note that is a todo wears its todo-ness as one card in the meta row: the checkbox,
	// its dates, and the way out. The registry defines the fields; this only draws them
	let {
		handle,
		draft,
		version = 0,
		soft = false,
		todayHost,
		editOpen = $bindable(false),
		onDraft,
		onRemove
	}: {
		handle?: Doc;
		draft?: string;
		version?: number;
		soft?: boolean;
		todayHost?: { el: HTMLElement; onChange: () => void } | null;
		editOpen?: boolean;
		onDraft?: (properties: string) => void;
		onRemove: () => void;
	} = $props();

	const TODO = 'tag:todo';
	let view = $state<View | null>(null);
	let row = $state<MemberRow | null>(null);

	const doneField = $derived(view?.fields.find((f) => f.id === `${TODO}/done`) ?? null);
	const dueField = $derived(view?.fields.find((f) => f.id === `${TODO}/due`) ?? null);
	const schedField = $derived(view?.fields.find((f) => f.id === `${TODO}/scheduled`) ?? null);
	const whoField = $derived(view?.fields.find((f) => f.id === `${TODO}/assigned`) ?? null);
	const repeatField = $derived(view?.fields.find((f) => f.id === `${TODO}/repeat`) ?? null);
	const repeats = $derived(
		row && repeatField ? repeatLabel(rawStatefulValue(row, repeatField)) : ''
	);
	const who = $derived(row && whoField ? readPerson(rawStatefulValue(row, whoField)) : null);
	const shared = $derived(
		!!handle && !!cloudStatus.sharing(handle.source.id, handle.relPath, handle.id)
	);
	const locked = $derived(
		!!handle && !cloudStatus.canEdit(handle.source.id, handle.relPath, handle.id)
	);
	const done = $derived(!!row && isTodoDone(row));

	const due = $derived(row && dueField ? dueState(row, dueField) : null);

	function dateOf(f: ViewField | null): string {
		if (!row || !f) return '';
		const v = rawStatefulValue(row, f);
		return v ? formatDateCompact(v as string) : '';
	}

	function isToday(f: ViewField | null): boolean {
		return (
			!!row && !!f && String(rawStatefulValue(row, f) ?? '').slice(0, 10) === isoDay(new Date())
		);
	}

	$effect(() => {
		const id = handle?.id;
		const properties = draft;
		void version;
		let live = true;
		View.forUnit(TODO, 'todo')
			.then(async (v) => {
				const [r] = id
					? await v.getMembers({ ids_in: [id] })
					: [{ id: '', source_id: '', rel_path: '', properties } as MemberRow];
				if (!live) return;
				view = v;
				row = (r as MemberRow) ?? null;
			})
			.catch((e) => console.error('todo card load failed', e));
		return () => {
			live = false;
		};
	});

	async function write(field: ViewField, value: unknown) {
		if (!view || !row) return;
		const before = row;
		row = { ...before, properties: withStatefulValue(before.properties, field, value) };
		if (!handle) {
			onDraft?.(row.properties);
			return;
		}
		const title = handle.title;
		try {
			const result = await view.writeFieldValue(handle.source.id, field, value, [before.id]);
			if (result.failed > 0) toasts.push(describeBulkFailure(result));
		} catch (e) {
			row = before;
			reportError(e, `${mark('note', title)} couldn't be saved.`, () => write(field, value));
		}
	}

	async function setDone(want: boolean) {
		if (!view || !row || !doneField || want === done) return;
		const turn = handle ? planTurn(row, want) : null;
		if (!turn || !handle) return write(doneField, want);
		const before = row;
		const title = handle.title;
		row = {
			...before,
			properties: turn.to.reduce(
				(props, w) => withStatefulValue(props, w.field, w.value),
				before.properties
			)
		};
		try {
			const failed = await runTurn(view, turn);
			if (failed) toasts.push(describeBulkFailure(failed));
		} catch (e) {
			row = before;
			reportError(e, `${mark('note', title)} couldn't be saved.`, () => setDone(want));
		}
	}

	async function setRepeat(value: unknown) {
		if (!row || !repeatField) return;
		const start = repeatStart(row, value);
		await write(repeatField, value);
		if (start) await write(start.field, start.value);
	}

	const statusField = $derived(view?.fields.find((f) => f.id === `${TODO}/status`) ?? null);

	async function setStatus(value: string) {
		if (!statusField) return;
		const want = statusIsDone(statusField, value);
		if (handle && row && repeatOf(row) && want !== done) return setDone(want);
		await write(statusField, value);
		if (doneField && want !== done) await write(doneField, want);
	}

	function statusItems(): CtxEntry[] {
		if (!statusField || !row) return [];
		const current = statusOf(row, statusField);
		return statusOptions(statusField).map((o) => ({
			label: o.value,
			pill: o.color,
			checked: o.value === current,
			action: () => setStatus(o.value)
		}));
	}

	function menu(): CtxEntry[] {
		const items: CtxEntry[] = [];
		const today = startOfDay(new Date());
		if (doneField && !locked)
			items.push({
				label: done ? 'Mark not done' : 'Mark done',
				icon: Check,
				action: () => setDone(!done)
			});
		if (statusField && row && !locked)
			items.push({ label: 'Set status', icon: CircleDashed, children: statusItems() });
		if (whoField && handle && !locked)
			items.push({
				label: 'Assign to…',
				icon: UserRound,
				panel: { draw: fieldPanel, id: whoField.id }
			});
		if (repeatField && !locked)
			items.push({
				label: 'Repeat',
				icon: Repeat,
				children: row
					? repeatEntries(rawStatefulValue(row, repeatField), repeatDay(row), setRepeat)
					: []
			});
		if (!locked && (dueField || schedField)) items.push({ divider: true });
		if (schedField && ![schedField, dueField].some(isToday))
			items.push({
				label: 'Add to today',
				icon: Sun,
				action: () => write(schedField, isoDay(today))
			});
		if (schedField && row)
			items.push({
				label: 'Schedule',
				icon: CalendarClock,
				children: scheduleEntries(
					rawStatefulValue(row, schedField),
					{ draw: fieldPanel, id: schedField.id },
					(v) => write(schedField, v)
				)
			});
		if (dueField && !locked) {
			items.push({
				label: 'Due today',
				icon: Calendar,
				action: () => write(dueField, isoDay(today))
			});
			items.push({
				label: 'Due tomorrow',
				icon: Calendar,
				action: () => write(dueField, isoDay(addDays(today, 1)))
			});
		}
		if ((schedField && dateOf(schedField)) || (!locked && dueField && dateOf(dueField)))
			items.push({ divider: true });
		if (schedField && dateOf(schedField))
			items.push({
				label: 'Clear scheduled date',
				icon: CalendarX,
				action: () => write(schedField, null)
			});
		if (dueField && !locked && dateOf(dueField))
			items.push({ label: 'Clear due date', icon: CalendarX, action: () => write(dueField, null) });
		if (locked) return items;
		items.push({ divider: true });
		items.push({ label: 'Remove from #todo', icon: SquareMinus, action: () => onRemove?.() });
		return items;
	}

	async function toggleToday() {
		if (!schedField) return;
		if (!row) return;
		await write(schedField, isToday(schedField) ? null : isoDay(new Date()));
		todayHost?.onChange();
	}

	function into(node: HTMLElement, host: HTMLElement) {
		host.prepend(node);
		return { destroy: () => node.remove() };
	}

	let editing: ViewField | null = $state(null);
	let editAnchor: HTMLElement | null = $state(null);

	function edit(e: MouseEvent, f: ViewField | null) {
		if (!f) return;
		editing = f;
		editAnchor = e.currentTarget as HTMLElement;
		editOpen = true;
	}
</script>

{#if view && row && handle && todayHost && schedField && !done && !isToday(dueField)}
	{@const on = isToday(schedField)}
	{#key todayHost.el}
		<button
			class="today-btn"
			class:on
			type="button"
			aria-pressed={on}
			title={on ? 'Remove from today' : 'Add to today'}
			aria-label={on ? 'Remove from today' : 'Add to today'}
			use:into={todayHost.el}
			onclick={toggleToday}
		>
			<Sun size={14} strokeWidth={1.75} />
		</button>
	{/key}
{/if}

{#if view && row}
	{@const TodoIcon = tagIcon(TODO)}
	<div class="todo" class:done class:soft use:ctxMenu={menu}>
		{#if handle && !soft}<span class="label">
				<TodoIcon size={12} strokeWidth={1.75} />todo
			</span>{/if}
		{#if !handle || dateOf(schedField)}
			{#if handle && !soft}<span class="sep"></span>{/if}
			<button
				class="date"
				class:set={!!dateOf(schedField)}
				type="button"
				title="Scheduled"
				aria-label={dateOf(schedField) ? `Scheduled ${dateOf(schedField)}` : 'Scheduled'}
				onclick={(e) => edit(e, schedField)}
			>
				<CalendarClock size={soft ? 14 : 12} strokeWidth={1.75} />
				{#if dateOf(schedField)}<span class="date-value">{dateOf(schedField)}</span>
				{:else if soft}Scheduled{:else if !handle}Schedule{/if}
			</button>
		{/if}
		{#if !soft}<span class="sep"></span>{/if}
		<button
			class="date"
			class:set={!!dateOf(dueField)}
			class:today={due === 'today'}
			class:overdue={due === 'overdue'}
			type="button"
			title="Due"
			aria-label={dateOf(dueField) ? `Due ${dateOf(dueField)}` : 'Due'}
			disabled={locked}
			onclick={(e) => edit(e, dueField)}
		>
			<Calendar size={soft ? 14 : 12} strokeWidth={1.75} />
			{#if dateOf(dueField)}<span class="date-value">{dateOf(dueField)}</span>
			{:else if soft || !handle}Due{/if}
		</button>
		{#if repeats}
			{#if !soft}<span class="sep"></span>{/if}
			<button
				class="date set"
				type="button"
				title="Repeats"
				aria-label="Repeats {repeats.toLowerCase()}"
				disabled={locked}
				onclick={(e) => edit(e, repeatField)}
			>
				<Repeat size={soft ? 14 : 12} strokeWidth={1.75} />
				<span class="date-value">{repeats}</span>
			</button>
		{/if}
		{#if whoField && (who || (shared && !locked))}
			{#if !soft}<span class="sep"></span>{/if}
			<button
				class="date"
				class:set={!!who}
				type="button"
				title={who ? `Assigned to ${who.name}` : 'Assign to someone'}
				disabled={locked}
				onclick={(e) => edit(e, whoField)}
			>
				{#if who}
					<Avatar seed={who.seed} name={who.name} size={16} />
					<span class="date-value">{who.name}</span>
				{:else}
					<UserRound size={soft ? 14 : 12} strokeWidth={1.75} />Assign
				{/if}
			</button>
		{/if}
		{#if !soft}<span class="sep"></span>{/if}
		{#if handle}
			<button
				class="check"
				type="button"
				role="checkbox"
				aria-checked={done}
				aria-label={done ? 'Mark not done' : 'Mark done'}
				title={done ? 'Todo: done' : 'Todo: not done'}
				disabled={locked}
				onclick={() => setDone(!done)}
			>
				<span class="box"><Check size={soft ? 10 : 8} strokeWidth={soft ? 3 : 3.5} /></span>
				{#if soft}{done ? 'Done' : 'Todo'}{/if}
			</button>
		{:else if statusField}
			<button
				class="date set"
				type="button"
				title="Status"
				onclick={(e) => contextMenu.showAt(e.currentTarget, statusItems)}
			>
				<StatusIcon
					kind={statusKind(statusField, statusOf(row, statusField))}
					color={statusColor(statusField, statusOf(row, statusField))}
					size={soft ? 14 : 12}
				/>
				{statusOf(row, statusField)}
			</button>
		{/if}
	</div>
	{#if editing}
		{@render cell(row, editing, editAnchor, editOpen, (open) => (editOpen = open))}
	{/if}
{/if}

{#snippet cell(
	row: MemberRow,
	field: ViewField,
	anchor: HTMLElement | null,
	open: boolean,
	setOpen: (open: boolean) => void
)}
	<CellEditor
		bind:open={() => open, setOpen}
		{anchor}
		{field}
		value={rawStatefulValue(row, field)}
		sourceId={handle?.source.id}
		relPath={handle?.relPath}
		docId={handle?.id}
		title={field.id === schedField?.id ? 'Scheduled' : 'Due'}
		day={repeatDay(row)}
		repeat={repeatField && rawStatefulValue(row, repeatField)}
		onRepeat={repeatField && !locked && field.id !== whoField?.id ? setRepeat : undefined}
		onChange={(v) => (field.id === repeatField?.id ? setRepeat(v) : write(field, v))}
	/>
{/snippet}

{#snippet fieldPanel(anchor: HTMLElement, id: string)}
	{@const field = view?.fields.find((f) => f.id === id)}
	{#if row && field}
		{@render cell(row, field, anchor, true, (open) => {
			if (!open) contextMenu.close();
		})}
	{/if}
{/snippet}

<style>
	/* a chip of the meta row, its buttons flush to its edges */
	.todo {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		height: 24px;
		border-radius: 6px;
		background: var(--chip-bg);
		font-family: var(--font-ui);
		font-size: 12px;
		color: var(--color-text-primary);
	}

	.label {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: 24px;
		padding: 0 8px;
		color: var(--color-ui-muted);
		font-weight: 600;
	}

	.todo.done .label {
		text-decoration: line-through;
		color: var(--color-ui-dulled);
	}

	.label :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-dulled);
	}

	.check {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: 24px;
		padding: 0 10px 0 6px;
		border: none;
		border-radius: 6px;
		background: transparent;
		font: inherit;
		font-weight: 600;
		color: var(--color-ui-muted);
		cursor: pointer;
		transition: background-color 80ms ease;
	}

	.box {
		box-sizing: border-box;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 14px;
		height: 14px;
		border: 1.5px solid var(--color-ui-muted);
		border-radius: 4px;
		color: transparent;
		transition:
			background-color 100ms ease,
			border-color 100ms ease,
			color 100ms ease;
	}

	.check:enabled:hover .box {
		border-color: var(--color-text-secondary);
	}

	.todo.done .box {
		background: var(--color-accent);
		border-color: var(--color-accent);
		color: #fff;
	}

	.sep {
		width: 1px;
		height: 14px;
		margin: 0 4px;
		background: var(--chip-divider);
	}

	.date {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: 24px;
		padding: 0 8px 0 6px;
		border: none;
		border-radius: 6px;
		background: transparent;
		font: inherit;
		color: var(--color-text-secondary);
		cursor: pointer;
		white-space: nowrap;
	}

	.date :global(svg) {
		color: var(--color-ui-muted);
	}

	.date-value {
		font-weight: 500;
	}

	.date:not(.set) {
		padding: 0 6px;
		color: var(--color-ui-dulled);
	}

	.date:not(.set) :global(svg) {
		color: var(--color-ui-dulled);
	}

	/* due today or overdue: the error colour on its wash, so the state reads at a glance */
	.date.today,
	.date.today :global(svg),
	.date.overdue,
	.date.overdue :global(svg) {
		color: var(--error-fg);
	}

	.date.today,
	.date.overdue {
		background: var(--error-bg);
	}

	.date:enabled:hover:not(.today):not(.overdue) {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.todo.soft {
		gap: 2px;
		background: transparent;
		font-size: 13px;
	}

	.todo.soft .date {
		gap: 6px;
		padding: 0 8px;
	}

	.todo.soft .check {
		order: -1;
		gap: 6px;
		padding: 0 8px;
		font-weight: 400;
		color: var(--color-text-secondary);
	}

	.todo.soft .check:enabled:hover {
		background: var(--chip-bg-hover);
	}

	/* a pressing date keeps its colour on hover; only its wash deepens */
	.date.today:hover,
	.date.overdue:hover {
		filter: brightness(0.96) saturate(1.2);
	}
</style>
