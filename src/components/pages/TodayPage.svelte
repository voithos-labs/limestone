<script lang="ts" module>
	import { SvelteSet } from 'svelte/reactivity';

	const flipped = new SvelteSet<string>();
</script>

<script lang="ts">
	import { itemKey } from '#lib/focus.js';
	import { onMount, untrack } from 'svelte';
	import {
		Cat,
		Check,
		ChevronDown,
		CircleCheckBig,
		EllipsisVertical,
		Folder as FolderIcon,
		Group,
		Image as ImageIcon,
		Lightbulb,
		ListChecks,
		NotebookPen,
		Plus,
		Repeat,
		Search
	} from '@lucide/svelte';
	import catAsleep from '#assets/art/cat-asleep.txt?raw';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import Doc from '#lib/models/Doc.js';
	import MarkdownHandle from '#lib/models/MarkdownHandle.js';
	import { onSourceReconciled } from '#lib/models/Source.js';
	import View, {
		TODO,
		TODO_ASSIGNED,
		TODO_DONE,
		TODO_DUE,
		TODO_REPEAT,
		TODO_SCHEDULED,
		TODO_SUBTASKS,
		ViewFace,
		type FilterNode,
		type MemberRow,
		type ViewField
	} from '#lib/models/View.svelte.js';
	import { ME } from '#lib/views/people.js';
	import {
		FaceRows,
		RowPlaces,
		createFromContext,
		noteTarget,
		openHow,
		undoKey
	} from '#lib/views/FaceRows.svelte.js';
	import {
		FINISHED_FIELD,
		finishedToday,
		isTodoDone,
		rawStatefulValue,
		repeatDay,
		repeatOf,
		valueFor
	} from '#lib/views/fieldValue.js';
	import { repeatLabel } from '#lib/views/repeat.js';
	import {
		DayClock,
		addDays,
		daysBetween,
		isoDay,
		parseDay,
		sameDay
	} from '#lib/views/journalDays.svelte.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import { folderId } from '#lib/models/Folder.js';
	import {
		TODAY_FOLDER,
		dailyHome,
		dailyNote,
		homeName,
		onDailyMoved,
		useForToday,
		type DailyHome
	} from '#lib/views/daily.js';
	import {
		addSourceRequest,
		reportError,
		type MenuEntry,
		palette,
		type PickItem
	} from '#lib/overlays.svelte.js';
	import { PageCover } from '#lib/views/pageCover.svelte.js';
	import { nameGuard } from '#lib/util/paths.js';
	import DocumentEditor from '../editor/DocumentEditor.svelte';
	import NoteDialog from '../views/NoteDialog.svelte';
	import Subtasks from '../views/Subtasks.svelte';
	import DateValueEditor from '../views/editors/DateValueEditor.svelte';
	import Menu from '../ui/Menu.svelte';
	import CoverTools from '../ui/CoverTools.svelte';
	import ScrollThumb from '../ui/ScrollThumb.svelte';
	import PageBanner from '../ui/PageBanner.svelte';
	import CoverSourceDialog from '../dialogs/CoverSourceDialog.svelte';
	import MoveDialog from '../dialogs/MoveDialog.svelte';
	import RowEditors from '../views/editors/RowEditors.svelte';

	let { editor, settings }: { editor: EditorState; settings: SettingsState } = $props();

	const NARROW = 900;
	const BACK_DAYS = 7;
	const AHEAD_DAYS = 6;
	const MAX_SUGGESTIONS = 3;

	const clock = new DayClock();
	let picked: Date | null = $state(null);
	const shown = $derived(picked ?? clock.today);
	const isToday = $derived(sameDay(shown, clock.today));
	const iso = $derived(isoDay(shown));
	const showNote = $derived(settings.get<boolean>('today.note') ?? true);
	const showCat = $derived(settings.get<boolean>('today.cat') ?? true);
	const byProject = $derived(settings.get<boolean>('today.by_project') ?? false);
	const showSubtasks = $derived(settings.get<boolean>('today.subtasks') ?? false);
	const showSuggestions = $derived(settings.get<boolean>('today.suggestions') ?? true);
	let pageEl: HTMLElement | null = $state(null);
	let pageWidth = $state(0);
	let scrollEl: HTMLElement | null = $state(null);
	const narrow = $derived(pageWidth > 0 && pageWidth < NARROW);

	const view = View.create('Today');
	view.fields.push(FINISHED_FIELD);
	const field = (id: string) => view.fields.find((f) => f.id === id)!;
	const tagsId = view.fields.find((f) => f.type === 'tags')!.id;
	const createdId = view.fields.find((f) => f.type === 'created_at')!.id;
	const done = field(TODO_DONE);
	const due = field(TODO_DUE);
	const scheduled = field(TODO_SCHEDULED);
	const repeat = field(TODO_REPEAT);
	const subtaskField = field(TODO_SUBTASKS);
	const face = ViewFace.create('list', [], undefined, [{ field_id: createdId, direction: 'asc' }]);

	const and = (...children: FilterNode[]): FilterNode => ({ op: 'and', children });
	const or = (...children: FilterNode[]): FilterNode => ({ op: 'or', children });
	const leaf = (field_id: string, op: string, value: unknown = null) =>
		({ field_id, op, value }) as FilterNode;

	const isTodo = leaf(tagsId, 'has_any', [TODO]);
	const mine = or(leaf(TODO_ASSIGNED, 'is_empty'), leaf(TODO_ASSIGNED, 'eq', ME));
	const scope = $derived.by(() => {
		const from = isoDay(addDays(clock.today, -BACK_DAYS));
		const until = isoDay(addDays(clock.today, AHEAD_DAYS));
		const near = (id: string) =>
			and(leaf(id, 'on_or_after', from), leaf(id, 'on_or_before', until));
		const planned = [
			leaf(TODO_SCHEDULED, 'eq', iso),
			leaf(TODO_DUE, 'eq', iso),
			leaf(FINISHED_FIELD.id, 'eq', iso)
		];
		if (isToday)
			planned.push(
				and(
					leaf(TODO_REPEAT, 'is_not_empty'),
					leaf(TODO_DONE, 'eq', false),
					or(leaf(TODO_SCHEDULED, 'before', iso), leaf(TODO_DUE, 'before', iso))
				)
			);
		if (!isToday || !showSuggestions) return and(isTodo, mine, or(...planned));
		return and(
			isTodo,
			mine,
			or(
				...planned,
				and(
					leaf(TODO_DONE, 'eq', false),
					or(near(TODO_DUE), near(TODO_SCHEDULED), leaf(createdId, 'on_or_after', from))
				)
			)
		);
	});

	const rows = new FaceRows(
		() => view,
		() => face,
		() => scope
	);
	const places = new RowPlaces(() => view, rows);
	let editors: RowEditors | null = $state(null);
	let loaded = $state(false);

	$effect(() => {
		rows.signature();
		untrack(
			() =>
				void rows.load(true).then(() => {
					loaded = true;
					return rows.catchUp();
				})
		);
	});
	onMount(() => rows.init());
	$effect(() =>
		onSourceReconciled(() => {
			void rows.load(true);
			void findNote();
		})
	);

	$effect(() => onDailyMoved(() => void findNote()));

	function dayOf(row: MemberRow, f: ViewField): string {
		return String(rawStatefulValue(row, f) ?? '').slice(0, 10);
	}
	const finishedOn = (row: MemberRow) => !!repeatOf(row) && dayOf(row, FINISHED_FIELD) === iso;
	const isDone = (row: MemberRow) =>
		isToday ? isTodoDone(row) : finishedOn(row) || isPlainDone(row);
	const isPlainDone = (row: MemberRow) => rawStatefulValue(row, done) === true;
	const isWaiting = (row: MemberRow) =>
		isToday && !!repeatOf(row) && !!repeatDay(row) && repeatDay(row) < iso && !isPlainDone(row);

	const todos = $derived(
		rows.rows.filter(
			(r) =>
				dayOf(r, scheduled) === iso ||
				dayOf(r, due) === iso ||
				isWaiting(r) ||
				(isToday ? finishedToday(r) : finishedOn(r))
		)
	);

	const groups = $derived.by(() => {
		if (!byProject) return [todos];
		const of = new Map<string, MemberRow[]>();
		for (const row of todos) {
			const place = places.of(row);
			const key = place?.project ? `${place.label}\n${place.synced ?? ''}` : '';
			of.set(key, [...(of.get(key) ?? []), row]);
		}
		return [...of]
			.sort(([a], [b]) => Number(!!a) - Number(!!b) || a.localeCompare(b))
			.map(([, group]) => group);
	});
	const suggestions = $derived(
		(isToday && showSuggestions ? rows.rows : [])
			.filter((r) => !todos.includes(r) && !isDone(r) && !(dayOf(r, scheduled) > iso))
			.filter((r) => cloudStatus.canEdit(r.source_id, r.rel_path, r.id))
			.map((row) => ({ row, rank: rank(row) }))
			.sort((a, b) => a.rank - b.rank)
			.slice(0, MAX_SUGGESTIONS)
			.map((s) => s.row)
	);
	const order = $derived(
		new Map([...groups.flat(), ...suggestions].map((r, i) => [r.id, Math.min(i * 8, 90)]))
	);
	let opening = $state(true);
	$effect(() => {
		if (!loaded || (showNote && !noteTab)) return;
		const timer = setTimeout(() => (opening = false), 300);
		return () => clearTimeout(timer);
	});

	function away(day: string): number | null {
		const d = parseDay(day);
		return d ? daysBetween(clock.today, d) : null;
	}

	const addedOn = (row: MemberRow) => isoDay(new Date(row.created_at));

	function rank(row: MemberRow): number {
		const ahead = away(dayOf(row, due));
		if (ahead !== null && ahead > 0 && ahead <= AHEAD_DAYS) return ahead === 1 ? 0 : 10 + ahead;
		const late = [ahead, away(dayOf(row, scheduled))].filter(
			(n) => n !== null && n < 0
		) as number[];
		if (late.length) return -Math.max(...late);
		return 100 - (away(addedOn(row)) ?? 0);
	}

	function dayName(day: string): string {
		const n = away(day);
		const d = parseDay(day);
		if (n === null || !d) return '';
		if (n === 0) return 'today';
		if (n === 1) return 'tomorrow';
		if (n === -1) return 'yesterday';
		if (Math.abs(n) < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
		return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}

	function reason(row: MemberRow): string {
		const ahead = away(dayOf(row, due));
		const planned = dayOf(row, scheduled);
		if (ahead !== null && ahead >= -BACK_DAYS && ahead <= AHEAD_DAYS)
			return `due ${dayName(dayOf(row, due))}`;
		return planned ? `from ${dayName(planned)}` : `added ${dayName(addedOn(row))}`;
	}

	const weekday = $derived(shown.toLocaleDateString(undefined, { weekday: 'long' }));
	const addLabel = $derived(isToday ? 'Add to today…' : `Add to ${weekday}…`);
	let adding = $state('');
	let busy = false;

	async function add() {
		const title = adding.trim();
		if (!title || busy) return;
		busy = true;
		adding = '';
		try {
			const into = and(isTodo, leaf(TODO_SCHEDULED, 'eq', iso));
			const { ctx, source } = await noteTarget(view, face, into);
			if (!source) {
				adding = title;
				addSourceRequest.open();
				return;
			}
			await createFromContext(view, ctx, source, title);
			await rows.load(true);
		} catch (e) {
			adding = adding || title;
			reportError(e, `That couldn't be added.`);
		} finally {
			busy = false;
		}
	}

	const findView = View.create('Today');
	const findFace = ViewFace.create('list', [], undefined, [{ field_id: due.id, direction: 'asc' }]);
	const findTags = findView.fields.find((f) => f.type === 'tags')!.id;
	const openTodos = and(leaf(findTags, 'has_any', [TODO]), mine, leaf(TODO_DONE, 'eq', false));
	const finder = new FaceRows(
		() => findView,
		() => findFace,
		() => openTodos
	);
	const sooner = (row: MemberRow) => dayOf(row, due) || '9999';
	async function openTodosFor(query: string) {
		findView.state.search = query;
		await finder.load(true);
		if (finder.error) throw new Error(finder.error);
		const found = finder.rows.filter(
			(r) =>
				dayOf(r, scheduled) !== iso &&
				dayOf(r, due) !== iso &&
				cloudStatus.canEdit(r.source_id, r.rel_path, r.id)
		);
		if (!query)
			found.sort((a, b) => sooner(a).localeCompare(sooner(b)) || b.created_at - a.created_at);
		const items = found.map((row): PickItem => {
			const hit = query ? finder.searchHits[row.id] : undefined;
			return {
				id: row.id,
				label: row.title,
				hint: dayOf(row, due) ? `due ${dayName(dayOf(row, due))}` : reason(row),
				emoji: places.of(row)?.emoji,
				icon: CircleCheckBig,
				match: hit?.match_indices,
				snippet: hit?.snippet ?? undefined,
				run: () => rows.writeCell(row, scheduled, iso),
				open: (how) => openRow(row.id, how)
			};
		});
		const fresh: PickItem[] = query
			? [{ id: 'new', label: `Add "${query}"`, icon: Plus, run: () => addNew(query) }]
			: [];
		return [
			{ title: 'Open todos', items },
			{ title: 'New', items: fresh }
		];
	}

	function openSearch() {
		palette.showPick({
			label: addLabel,
			verb: 'add',
			empty: 'Nothing else is open',
			load: openTodosFor
		});
	}

	function addNew(title: string) {
		adding = title;
		return add();
	}

	function onAddKey(e: KeyboardEvent) {
		if (e.isComposing) return;
		if (e.key === 'Enter') {
			e.preventDefault();
			void add();
		} else if (e.key === 'Escape') (e.currentTarget as HTMLElement).blur();
	}

	let noteDialog: NoteDialog | null = $state(null);
	const tab = untrack(() => editor.focusedTab);

	function openRow(id: string, how: boolean | 'side' = false) {
		Doc.load(id)
			.then((d) => {
				if (how === 'side' || (!how && editor.peer))
					editor.beside().openDetail(TabState.docContent(d), 'Today');
				else if (!how && d instanceof MarkdownHandle && !d.deletedAt && noteDialog)
					noteDialog.open(d);
				else editor.openDoc(d);
			})
			.catch((e) => reportError(e, "That note couldn't be opened."));
	}

	let note: MarkdownHandle | null = $state.raw(null);
	let noteTab: TabState | null = $state.raw(null);
	let noteEl: HTMLElement | null = $state(null);
	let docEditor: DocumentEditor | null = $state(null);
	let noteDay = $state(untrack(() => shown));
	let finding = 0;

	function followDay() {
		if (picked || !noteEl?.contains(document.activeElement)) noteDay = shown;
	}
	$effect(() => {
		void shown;
		untrack(followDay);
	});
	$effect(() => {
		void [noteDay, showNote, settings.get(TODAY_FOLDER)];
		untrack(() => void findNote());
	});

	async function findNote() {
		const token = ++finding;
		try {
			const next = showNote ? await dailyNote(noteDay) : null;
			if (token !== finding) return;
			const samePath =
				!!note && !!next && note.source.id === next.source.id && note.relPath === next.relPath;
			if (note && next && note.id === next.id) return;
			if (samePath && (next!.isUnlisted || !note!.isUnlisted)) return;
			note = next;
			noteTab = next ? new TabState(TabState.docContent(next), { props_open: false }) : null;
		} catch (e) {
			console.error('daily note unread', e);
		}
	}

	function onNoteClick(e: MouseEvent) {
		if ((e.target as Element).closest('.block-host, button, a')) return;
		docEditor?.focusEnd();
	}

	const date = $derived(
		shown.toLocaleDateString(undefined, {
			month: 'long',
			day: 'numeric',
			...(shown.getFullYear() === clock.today.getFullYear() ? {} : { year: 'numeric' })
		})
	);

	let dateOpen = $state(false);
	let dateEl: HTMLElement | null = $state(null);

	function pickDay(value: string | null) {
		const d = parseDay(value);
		picked = d && !sameDay(d, clock.today) ? d : null;
	}

	const cover = new PageCover(
		untrack(() => settings),
		'today',
		{
			root: () => pageEl,
			contrast: () => 4.5
		}
	);

	let optionsOpen = $state(false);
	let optionsEl: HTMLElement | null = $state(null);
	let folderOpen = $state(false);
	let home: DailyHome | null = $state.raw(null);

	const optionItems = $derived<MenuEntry[]>([
		{ value: 'note', label: 'Daily note', icon: NotebookPen },
		{ value: 'suggestions', label: 'Suggestions', icon: Lightbulb },
		{ value: 'subtasks', label: 'Subtasks', icon: ListChecks },
		{ value: 'by_project', label: 'Group by project', icon: Group },
		...(narrow || !showNote ? [] : [{ value: 'cat', label: 'Cat', icon: Cat }]),
		{ kind: 'divider' },
		...(cover.url ? [] : [{ value: 'cover', label: 'Add cover', icon: ImageIcon }]),
		{
			value: 'folder',
			label: 'Notes folder…',
			icon: FolderIcon,
			hint: home ? homeName(home) : undefined
		}
	]);
	const optionsOn = $derived([
		...(showNote ? ['note'] : []),
		...(showSuggestions ? ['suggestions'] : []),
		...(showSubtasks ? ['subtasks'] : []),
		...(byProject ? ['by_project'] : []),
		...(showCat ? ['cat'] : [])
	]);

	async function openOptions() {
		optionsOpen = !optionsOpen;
		home = await dailyHome().catch(() => null);
	}

	function onOption(value: string) {
		if (value === 'folder' || value === 'cover') {
			optionsOpen = false;
			if (value === 'cover') cover.picking = true;
			else folderOpen = true;
			return;
		}
		if (value === 'subtasks') flipped.clear();
		settings
			.set(`today.${value}`, !optionsOn.includes(value))
			.catch((e) => reportError(e, "That couldn't be saved."));
	}
</script>

<svelte:window onkeydown={(e) => undoKey(e, view.id, pageEl)} />

<div
	class="today"
	class:covered={!!cover.url}
	class:full={cover.full}
	class:adjusting={cover.adjusting}
	style:--ink={cover.ink || null}
	bind:this={pageEl}
	bind:clientWidth={pageWidth}
	role="presentation"
	onpointermove={(e) => cover.track(e)}
	onpointerleave={() => (cover.nearTop = false)}
>
	{#if cover.full}<PageBanner {cover} />{/if}
	<ScrollThumb scroller={scrollEl} top={cover.url && !cover.full ? 208 : 63} />
	<div class="scroll" bind:this={scrollEl}>
		{#if cover.url && !cover.full}<PageBanner {cover} />{/if}
		<div class="tools" style:--tool-ink={cover.toolInk || null}>
			{#if cover.url}
				<CoverTools shown={cover.nearTop} split tools={cover.tools} />
			{/if}
			<button
				class="options"
				type="button"
				title="Today options"
				aria-label="Today options"
				bind:this={optionsEl}
				onclick={openOptions}
			>
				<EllipsisVertical size={16} />
			</button>
		</div>
		<div class="inner" class:narrow class:alone={!showNote}>
			<h1>
				<button
					class="date"
					type="button"
					title="Pick a day"
					bind:this={dateEl}
					onclick={() => (dateOpen = !dateOpen)}
				>
					<b>{weekday}</b>
					{date}
					<ChevronDown size={16} strokeWidth={1.75} />
				</button>
				{#if picked}
					<button class="back" type="button" title="Back to today" onclick={() => (picked = null)}>
						Today
					</button>
				{/if}
			</h1>

			<div class="bar">
				{#if showCat}<pre class="cat" aria-hidden="true">{catAsleep}</pre>{/if}
				<input
					type="text"
					placeholder={addLabel}
					aria-label={addLabel}
					spellcheck="false"
					bind:value={adding}
					onkeydown={onAddKey}
					use:nameGuard
				/>
				<CircleCheckBig size={16} strokeWidth={1.75} />
				<button
					class="find-btn search-open"
					type="button"
					title="Find a todo to add"
					aria-label="Find a todo to add"
					onclick={openSearch}
				>
					<Search size={16} strokeWidth={1.55} />
				</button>
			</div>

			<div class="list" class:opening data-arrows=".row, .step:enabled">
				{#each groups as group (group[0]?.id)}
					<div class="group">
						{#each group as row (row.id)}
							{@const checked = isDone(row)}
							{@const place = places.of(row)}
							{@const subtasks = valueFor(subtaskField, row)}
							{@const unfolded = !!subtasks && showSubtasks !== flipped.has(row.id)}
							<div
								class="row"
								class:done={checked}
								data-id={row.id}
								style:--in-delay="{order.get(row.id)}ms"
								role="group"
								aria-label={row.title}
								tabindex="-1"
								onkeydown={(e) =>
									itemKey(
										e,
										(how) => openRow(row.id, how),
										() => rows.toggle(row, done)
									)}
								oncontextmenu={(e) => editors?.menu(e, row.id)}
							>
								<button
									class="check"
									type="button"
									tabindex="-1"
									role="checkbox"
									aria-checked={checked}
									aria-label="Done"
									onclick={() => rows.toggle(row, done)}
								>
									<span class="box"><Check size={12} strokeWidth={3} /></span>
								</button>
								<button
									class="name"
									type="button"
									tabindex="-1"
									onclick={(e) => openRow(row.id, openHow(e))}
								>
									<span class="text">{row.title}</span>
									{#if dayOf(row, due) && !checked}<small>
											due {dayName(dayOf(row, due))}
										</small>{/if}
								</button>
								{#if subtasks}
									<button
										class="count"
										type="button"
										tabindex="-1"
										aria-expanded={unfolded}
										title={unfolded ? 'Hide subtasks' : 'Show subtasks'}
										onclick={() =>
											flipped.has(row.id) ? flipped.delete(row.id) : flipped.add(row.id)}
									>
										{subtasks}
									</button>
								{/if}
								{#if repeatOf(row)}
									<button
										class="repeat"
										type="button"
										tabindex="-1"
										title={repeatLabel(rawStatefulValue(row, repeat))}
										aria-label="Repeats: {repeatLabel(rawStatefulValue(row, repeat))}"
										onclick={(e) => editors?.edit(row, repeat, e.currentTarget)}
									>
										<Repeat size={14} strokeWidth={1.75} />
									</button>
								{/if}
								{#if place && (byProject || checked || !dayOf(row, due))}
									<button
										class="place"
										type="button"
										tabindex="-1"
										title={place.label}
										onclick={(e) => openRow(row.id, openHow(e))}
									>
										<small>{place.emoji ?? place.label}</small>
									</button>
								{/if}
							</div>
							{#if unfolded}
								<Subtasks {row} {rows} />
							{/if}
						{/each}
					</div>
				{/each}
				{#if loaded && suggestions.length}
					<h2 class:first={!todos.length}>Suggestions</h2>
					{#each suggestions as row (row.id)}
						<button
							class="row suggestion"
							type="button"
							data-id={row.id}
							style:--in-delay="{order.get(row.id)}ms"
							title="Add to today"
							onclick={(e) => {
								const how = openHow(e);
								if (how) openRow(row.id, how);
								else void rows.writeCell(row, scheduled, iso);
							}}
							oncontextmenu={(e) => editors?.menu(e, row.id)}
						>
							<span class="text">{row.title}</span>
							<small>{reason(row)}</small>
						</button>
					{/each}
				{/if}
			</div>

			{#if showNote}
				<div
					class="note"
					class:opening={opening && !!noteTab}
					role="presentation"
					bind:this={noteEl}
					onclick={onNoteClick}
					onfocusout={() => setTimeout(followDay)}
				>
					<h2 class="note-head">Daily note</h2>
					{#if noteTab}
						{#key noteTab}
							<DocumentEditor
								bind:this={docEditor}
								tab={noteTab}
								{editor}
								{settings}
								flow
								bare
								placeholder={isToday ? 'Write about today…' : `Write about ${weekday}…`}
								findBar={false}
								showOpenFolder={false}
								onDeleted={() => {
									note = null;
									void findNote();
								}}
							/>
						{/key}
					{/if}
				</div>
			{/if}
		</div>
	</div>
	<RowEditors bind:this={editors} {view} {rows} onOpen={openRow} />
	<NoteDialog
		bind:this={noteDialog}
		{tab}
		{editor}
		{settings}
		onOpen={openRow}
		onChanged={() => rows.load(true)}
	/>
</div>

<DateValueEditor
	bind:open={dateOpen}
	anchor={dateEl}
	value={iso}
	allowTime={false}
	clearable={false}
	onChange={pickDay}
/>

<CoverSourceDialog bind:open={cover.picking} maxEdge={3840} onPicked={(ref) => cover.pick(ref)} />

<Menu
	bind:open={optionsOpen}
	anchor={optionsEl}
	items={optionItems}
	multiple
	selectedValues={optionsOn}
	onSelect={onOption}
	minWidth={200}
/>

{#if home}
	<MoveDialog
		bind:open={folderOpen}
		value={folderId(home.source.id, home.dir)}
		name="daily notes"
		shared={false}
		pick
		onMove={useForToday}
	/>
{/if}

<style>
	.today {
		--cover-gap: 4px;
		position: relative;
		height: calc(100% - 2 * var(--cover-gap));
		margin: var(--cover-gap);
		border-radius: 6px;
		overflow: hidden;
		font-family: var(--font-ui);
		color: var(--color-text-primary);
	}

	.scroll {
		position: relative;
		height: 100%;
		overflow-y: auto;
		scrollbar-width: none;
	}

	.scroll::-webkit-scrollbar {
		display: none;
	}

	.inner {
		position: relative;
		display: grid;
		grid-template: 'date bar' 44px 'note list' 1fr / minmax(0, 6fr) minmax(0, 5fr);
		gap: 26px var(--side-gap);
		box-sizing: border-box;
		max-width: calc(var(--view-max-width) + 80px);
		min-height: 100%;
		margin: 0 auto;
		padding: calc(96px - var(--cover-gap)) 64px 60px;
	}

	.inner.narrow {
		grid-template: 'date' 44px 'bar' 44px 'list' auto 'note' 1fr / minmax(0, var(--feed-width));
		justify-content: center;
		row-gap: 20px;
		padding: calc(66px - var(--cover-gap)) 24px 60px;
	}

	.inner.alone {
		grid-template: 'date' 44px 'bar' 44px 'list' auto / minmax(0, var(--feed-width));
		justify-content: center;
		row-gap: 20px;
		align-content: start;
	}

	.tools {
		position: absolute;
		top: calc(12px - var(--cover-gap));
		right: calc(12px - var(--cover-gap));
		z-index: 2;
		display: flex;
	}

	.options {
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		padding: 0;
		border: none;
		border-radius: 8px;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.options:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.date,
	.back {
		display: inline-flex;
		align-items: center;
		border: none;
		background: transparent;
		font: inherit;
		color: inherit;
		cursor: pointer;
	}

	.date {
		gap: 7px;
		height: 36px;
		margin-left: -10px;
		padding: 0 10px;
		border-radius: 8px;
	}

	.date:hover {
		background: var(--chip-bg);
	}

	.date :global(svg) {
		color: var(--color-ui-muted);
	}

	.back {
		height: 30px;
		margin-left: 6px;
		padding: 0 13px;
		border-radius: 15px;
		outline: none;
		background: rgb(var(--color-accent-rgb) / 0.2);
		font-size: 13px;
		font-weight: 600;
		line-height: 1;
		color: var(--color-accent);
		transition: background-color 160ms ease;
	}

	.back:hover {
		background: rgb(var(--color-accent-rgb) / 0.3);
	}

	.back:focus-visible {
		box-shadow: inset 0 0 0 2px var(--color-text-primary);
	}

	h1 {
		display: flex;
		align-items: center;
		grid-area: date;
		margin: 0;
		font-size: 23px;
		font-weight: 400;
		line-height: 44px;
		color: var(--color-ui-dulled);
		white-space: nowrap;
		animation:
			row-in 420ms ease backwards,
			date-rise 420ms cubic-bezier(0.2, 0.7, 0.3, 1) backwards;
	}

	@keyframes date-rise {
		from {
			transform: translateY(5px);
		}
	}

	h1 b {
		font-weight: 600;
	}

	.bar {
		grid-area: bar;
		position: relative;
		color: var(--color-accent);
	}

	.bar > :global(svg) {
		position: absolute;
		top: 14px;
		right: 66px;
		pointer-events: none;
	}

	.find-btn {
		position: absolute;
		top: 0;
		right: 0;
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		padding: 0;
		border: none;
		border-radius: 50%;
		--box-bg: var(--chip-bg);
		color: var(--color-ui-dulled);
		cursor: pointer;
		background: var(--box-bg);
	}

	:global(:root[data-theme-type='light']) .find-btn,
	.find-btn:hover {
		--box-bg: var(--chip-bg-hover);
	}

	.find-btn:hover {
		color: var(--color-text-primary);
	}

	.bar > input {
		box-sizing: border-box;
		width: calc(100% - 52px);
		height: 44px;
		padding: 0 44px 0 20px;
		border: none;
		border-radius: 22px;
		outline: none;
		--box-bg: var(--chip-bg);
		font: inherit;
		font-size: 15px;
		color: var(--color-text-primary);
		transition: background-color 140ms ease;
		background: var(--box-bg);
	}

	:global(:root[data-theme-type='light']) .bar > input,
	.bar > input:hover,
	.bar > input:focus {
		--box-bg: var(--chip-bg-hover);
	}

	.bar > input::placeholder {
		color: var(--color-ui-muted);
		opacity: 1;
	}

	.cat {
		position: absolute;
		right: 72px;
		bottom: 100%;
		margin: 0 0 -2px;
		font-family: var(--font-mono);
		font-size: 11px;
		line-height: 1.15;
		color: var(--color-ui-muted);
		pointer-events: none;
		user-select: none;
	}

	.list {
		grid-area: list;
		min-width: 0;
	}

	.row {
		display: flex;
		align-items: center;
		box-sizing: border-box;
		width: calc(100% + 20px);
		height: 36px;
		margin: 0 -10px;
		border-radius: 8px;
		font-size: 14px;
	}

	.list.opening h2,
	.list.opening .row,
	.note.opening {
		animation: row-in 140ms ease both;
		animation-delay: var(--in-delay, 0ms);
	}

	@keyframes row-in {
		from {
			opacity: 0;
		}
	}

	.row:focus-visible {
		box-shadow: none;
		--row-mark: var(--focus-mark) 0 50% / 2px 16px no-repeat;
	}

	.row:hover,
	.row:focus-visible {
		background: var(--row-mark, none), var(--chip-bg);
	}

	.check,
	.name,
	.count,
	.repeat,
	.place,
	.suggestion {
		padding: 0;
		border: none;
		background: transparent;
		font: inherit;
		font-size: 14px;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}

	.check {
		display: grid;
		place-items: center;
		flex-shrink: 0;
		width: 40px;
		height: 36px;
		margin-right: -2px;
	}

	.box {
		display: grid;
		place-items: center;
		box-sizing: border-box;
		width: 18px;
		height: 18px;
		border: 1.5px solid var(--color-ui-muted);
		border-radius: 5px;
		color: transparent;
	}

	.check:hover .box {
		border-color: var(--color-accent);
	}

	.done .box {
		border-color: var(--color-accent);
		background: var(--color-accent);
		color: var(--color-accent-contrast);
	}

	.name {
		flex: 1;
		display: flex;
		align-items: center;
		min-width: 0;
		height: 100%;
		padding-right: 10px;
	}

	.text {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.done .text {
		color: var(--color-ui-muted);
		text-decoration: line-through;
	}

	.count,
	.repeat {
		flex-shrink: 0;
		display: grid;
		place-items: center;
		height: 26px;
		min-width: 26px;
		border-radius: 6px;
		color: var(--color-ui-muted);
	}

	.count {
		padding: 0 5px;
		font-size: 12px;
		font-variant-numeric: tabular-nums;
	}

	.count:hover,
	.repeat:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.count:last-child,
	.repeat:last-child {
		margin-right: 4px;
	}

	.place {
		flex-shrink: 0;
		height: 100%;
		padding: 0 10px 0 6px;
	}

	.place small {
		display: block;
		margin-left: 0;
	}

	small {
		flex-shrink: 0;
		max-width: 110px;
		margin-left: 12px;
		overflow: hidden;
		font-size: 12px;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--color-ui-muted);
	}

	.group + .group {
		margin-top: 10px;
	}

	h2 {
		margin: 26px 0 6px;
		font-size: 13px;
		font-weight: 600;
		line-height: 20px;
	}

	h2.first {
		margin-top: 8px;
	}

	.suggestion {
		padding: 0 10px;
		color: var(--color-ui-dulled);
	}

	.suggestion:hover,
	.suggestion:focus-visible {
		color: var(--color-text-primary);
	}

	.note {
		grid-area: note;
		min-width: 0;
		margin: 0 -24px;
		min-height: 160px;
		cursor: text;
	}

	.covered .inner {
		padding-top: 174px;
	}

	.covered .inner.narrow,
	.covered .inner.alone {
		padding-top: 110px;
	}

	.covered h1 {
		position: relative;
		top: -18px;
	}

	.full h1 {
		top: 0;
	}

	.covered .narrow h1,
	.covered .alone h1 {
		top: 18px;
	}

	.covered h1,
	.covered .date :global(svg),
	.covered .cat {
		color: var(--ink, var(--color-text-primary));
	}

	.covered .cat {
		margin-bottom: 1px;
	}

	.covered .back {
		background: linear-gradient(rgb(var(--color-accent-rgb) / 0.2) 0 0) var(--color-surface);
	}

	.covered .options,
	.covered .options:hover {
		background: transparent;
		color: var(--tool-ink, var(--color-text-primary));
	}

	.covered .options {
		opacity: 0.75;
		transition: opacity 120ms ease;
	}

	.covered .options:hover,
	.covered .options:focus-visible {
		opacity: 1;
	}

	.covered .bar > input,
	.covered .find-btn {
		background: linear-gradient(var(--box-bg) 0 0) var(--color-surface);
		box-shadow: var(--menu-shadow);
	}

	.adjusting .tools {
		visibility: hidden;
	}

	.adjusting h1,
	.adjusting .bar,
	.full.adjusting .list,
	.full.adjusting .note {
		opacity: 0.35;
	}

	.full .list,
	.full .note {
		align-self: start;
		border-radius: 12px;
		background: var(--color-surface);
		box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
	}

	.full .list {
		padding: 10px 20px;
	}

	.full .list:empty {
		display: none;
	}

	.full .note {
		margin: 0;
		padding: 10px 0;
	}

	.inner:not(.narrow) .note {
		margin-top: -16px;
	}

	.covered .inner:not(.narrow) .note {
		margin-top: -28px;
	}

	.full .inner:not(.narrow) .note,
	.full .inner:not(.narrow, .alone) .list {
		margin-top: -12px;
	}

	.note-head {
		display: none;
	}

	.narrow .note-head {
		display: block;
		margin: 6px 24px;
	}

	.narrow .cat,
	.alone .cat {
		display: none;
	}
</style>
