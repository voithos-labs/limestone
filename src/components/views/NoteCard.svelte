<script module lang="ts">
	import { SvelteSet } from 'svelte/reactivity';

	const failedImages = new SvelteSet<string>();
</script>

<script lang="ts">
	import { itemKey } from '#lib/focus.js';
	import { Bookmark, Check, Cloud, PanelRight, Sun } from '@lucide/svelte';
	import { openHow } from '#lib/views/FaceRows.svelte.js';
	import { startMove, endMove } from '#lib/views/move.svelte.js';
	import type { MemberRow, ViewField } from '#lib/models/View.svelte.js';
	import type { FaceRows } from '#lib/views/FaceRows.svelte.js';
	import type { Preview } from '#lib/views/FaceRows.svelte.js';
	import { isStatusField } from '#lib/models/View.svelte.js';
	import { checkDone, statusOf, statusKind, statusColor } from '#lib/views/fieldValue.js';
	import StatusIcon from './StatusIcon.svelte';
	import { leave } from '#lib/views/FaceRows.svelte.js';
	import { highlightTitle, highlightSnippet } from '#lib/util/dom.js';
	import RowChips from './RowChips.svelte';
	import PdfIcon from '../ui/PdfIcon.svelte';
	import Avatar from '../ui/Avatar.svelte';
	import SharedMark from '../ui/SharedMark.svelte';
	import TodayMark from '../ui/TodayMark.svelte';
	import type RowEditors from './editors/RowEditors.svelte';
	import { isBuiltinUnit } from '#lib/models/View.svelte.js';
	import { formatDateCompact, isStampTitle } from '#lib/views/dateFormat.js';

	// A note as a card: the list row folded onto three lines. Same lanes, same chips, same two
	// modes, so a grid and a board read like the list they sit next to
	let {
		row,
		rows,
		editors,
		checkField = null,
		inline = [],
		meta = [],
		editMode = false,
		preview,
		body = 'fixed',
		onOpen,
		moveable = false,
		quiet = false,
		tagged = true,
		place = null,
		person = null,
		chip = '',
		project = null,
		date
	}: {
		row: MemberRow;
		rows: FaceRows;
		editors?: RowEditors;
		checkField?: ViewField | null;
		inline?: ViewField[];
		meta?: ViewField[];
		editMode?: boolean;
		preview?: Preview;
		body?: 'fixed' | 'flow' | 'brief' | 'none'; // grid: a fixed window; masonry: as tall as it is; board: a couple of lines, only when there are some
		onOpen?: (rowId: string, newTab?: boolean | 'side') => void;
		moveable?: boolean;
		quiet?: boolean;
		tagged?: boolean;
		place?: { label: string; emoji?: string; synced?: string } | null;
		person?: { seed: string; name: string } | null;
		chip?: string;
		project?: { emoji?: string } | null;
		date?: string | number;
	} = $props();

	// a card stacks its fields in the face's display order, whichever lane a row would put them in
	const fields = $derived.by(() => {
		const ids = new Set([...inline, ...meta].map((f) => f.id));
		return rows.shown.filter((f) => ids.has(f.id));
	});
	const member = $derived(checkField ? rows.memberOf(row, checkField) : false);
	const done = $derived(member && checkField ? checkDone(row, checkField) : false);
	const hit = $derived(rows.searchHits[row.id]);
	const snippet = $derived(hit?.snippet?.trim() ? highlightSnippet(hit.snippet) : '');

	// ── Rename in place ────────────────────────────────────────────────────────
	const quietTags = $derived(
		quiet && tagged
			? (rows.rowTags[row.id] ?? []).filter(
					(t) => !(checkField?.unit === t.id || isBuiltinUnit(t.id) || rows.hiddenTags.has(t.slug))
				)
			: []
	);
	const FOOT_TYPES = ['tags', 'folder', 'created_at', 'updated_at'];
	const extras = $derived(
		quiet ? fields.filter((f) => !FOOT_TYPES.includes(f.type) && f.id !== checkField?.id) : []
	);
	const untitled = $derived(
		quiet &&
			!(checkField && member) &&
			!hit?.match_indices?.length &&
			isStampTitle(row.title) &&
			!!(preview?.text || preview?.image)
	);

	const sharing = $derived(quiet && !person && !project ? rows.sharing(row) : null);
	const onToday = $derived(quiet && !person && !project && rows.onToday(row));
	const todayToggle = $derived(quiet && !project && !done ? rows.todayToggle(row) : null);
	const footed = $derived(
		!!place ||
			!!person ||
			quietTags.length > 0 ||
			date !== undefined ||
			row.document_type === 'pdf' ||
			(!!sharing && untitled)
	);
	const imgOk = $derived(!!preview?.image && !failedImages.has(preview.image));
	const hasBody = $derived(
		body === 'fixed' || (body !== 'none' && (snippet || preview?.text || (preview?.image && imgOk)))
	);
</script>

<div
	class="card"
	class:done
	class:quiet
	class:sunny={onToday}
	class:slim={!hasBody && !footed}
	class:untitled
	class:project={!!project}
	class:editable={editMode}
	role="listitem"
	data-id={row.id}
	data-leaving={rows.leaving.has(row.id) ? '' : undefined}
	tabindex="-1"
	draggable={moveable && rows.canMove(row)}
	out:leave={{ mode: body === 'none' ? 'row' : 'card' }}
	ondragstart={(e) => startMove(e, { kind: 'doc', id: row.id })}
	ondragend={endMove}
	onclick={(e) => onOpen?.(row.id, openHow(e))}
	onauxclick={(e) => {
		if (e.button === 1) onOpen?.(row.id, true);
	}}
	oncontextmenu={(e) => editors?.menu(e, row.id)}
	aria-label={row.title || preview?.text || 'untitled'}
	onkeydown={(e) =>
		itemKey(
			e,
			(how) => onOpen?.(row.id, how),
			member && checkField && (() => rows.toggle(row, checkField))
		)}
>
	<div class="head">
		{#if checkField && isStatusField(checkField)}
			{@const sv = statusOf(row, checkField)}
			<button
				class="check status"
				type="button"
				tabindex="-1"
				aria-label="Change status"
				title={sv}
				disabled={rows.locked(row, checkField)}
				onclick={(e) => {
					e.stopPropagation();
					editors?.edit(row, checkField, e.currentTarget as HTMLElement);
				}}
			>
				<StatusIcon
					kind={statusKind(checkField, sv)}
					color={statusColor(checkField, sv)}
					size={16}
				/>
			</button>
		{:else if checkField && member}
			<button
				class="check"
				class:done
				type="button"
				tabindex="-1"
				role="checkbox"
				aria-checked={done}
				aria-label={done ? 'Mark not done' : 'Mark done'}
				disabled={rows.locked(row, checkField)}
				onclick={(e) => {
					e.stopPropagation();
					rows.toggle(row, checkField);
				}}
			>
				<span class="box"><Check size={11} strokeWidth={3} /></span>
			</button>
		{:else if checkField && !quiet}
			<span
				class="check inert"
				title={member ? "This folder doesn't store metadata in its files" : 'Not a todo'}
			>
				<span class="box"></span>
			</span>
		{/if}
		{#if project}
			<span class="project-icon">
				{#if project.emoji}{project.emoji}{:else}<Bookmark size={15} strokeWidth={1.75} />{/if}
			</span>
		{/if}
		<span class="name">
			{#if !untitled}
				<span class="name-text">
					{@html highlightTitle(row.title || 'untitled', hit?.match_indices ?? [])}
				</span>
			{/if}
		</span>
		{#if sharing && !footed}
			<span class="head-shared">
				<SharedMark {sharing} />
			</span>
		{/if}
		{#if todayToggle}
			<button
				class="card-btn today-btn"
				class:on={todayToggle.on}
				type="button"
				tabindex="-1"
				aria-pressed={todayToggle.on}
				aria-label={todayToggle.on ? 'Remove from today' : 'Add to today'}
				title={todayToggle.on ? 'Remove from today' : 'Add to today'}
				onclick={(e) => {
					e.stopPropagation();
					todayToggle.run();
				}}
			>
				<Sun size={14} strokeWidth={1.75} />
			</button>
		{:else if onToday}
			<span class="today-fixed"><TodayMark /></span>
		{/if}
		{#if !project}
			<button
				class="card-btn side-btn"
				type="button"
				tabindex="-1"
				aria-label="Open to the side"
				title="Open to the side"
				onclick={(e) => {
					e.stopPropagation();
					onOpen?.(row.id, 'side');
				}}
			>
				<PanelRight size={14} strokeWidth={1.75} />
			</button>{/if}
	</div>

	{#if hasBody}
		<div class="body" class:flow={body === 'flow'} class:brief={body === 'brief'}>
			{#if preview?.image && imgOk}
				<img
					class="image"
					src={preview.image}
					alt=""
					draggable="false"
					onerror={() => preview?.image && failedImages.add(preview.image)}
				/>
				{#if untitled && preview.text}
					<p class="text">{preview.text}</p>
				{/if}
			{:else if snippet}
				<p class="text">{@html snippet}</p>
			{:else if preview?.text}
				<p class="text">{preview.text}</p>
			{:else if row.document_type === 'md'}
				<p class="text empty">Empty note</p>
			{/if}
		</div>
	{/if}

	{#if editMode && !quiet && fields.length}
		<div class="empties">
			<RowChips
				{row}
				{fields}
				{rows}
				{editMode}
				compact
				pick="empty"
				onEdit={(r, f, a) => editors?.edit(r, f, a)}
				onTags={(r, a) => editors?.tags(r, a)}
			/>
		</div>
	{/if}

	{#if extras.length}
		<div class="empties">
			<RowChips
				{row}
				fields={extras}
				{rows}
				{editMode}
				compact
				pick="filled"
				onEdit={(r, f, a) => editors?.edit(r, f, a)}
				onTags={(r, a) => editors?.tags(r, a)}
			/>
		</div>
	{/if}

	{#if quiet && footed}
		<div class="quiet-foot">
			{#if row.document_type === 'pdf'}
				<span class="quiet-pdf" title="PDF"><PdfIcon size={14} /></span>
			{/if}
			{#if person}<Avatar seed={person.seed} name={person.name} size={18} />{/if}
			<span class="quiet-where">
				{#if person}<span>{person.name}</span>{/if}
				{#if place}
					<span>
						{#if place.emoji}<span class="quiet-emoji">
								{place.emoji}
							</span>{/if}{place.label}{#if place.synced && !sharing}
							<span class="cloud" title={`Synced in ${place.synced}`}><Cloud size={12} /></span>
						{/if}
					</span>
				{/if}
				{#each quietTags as t (t.id)}<span># {t.slug}</span>{/each}
			</span>
			{#if sharing}<SharedMark {sharing} />{/if}
			{#if chip}<span class="quiet-chip">{chip}</span>{/if}
			{#if date !== undefined}<span class="quiet-date">{formatDateCompact(date)}</span>{/if}
		</div>
	{:else if !quiet && (fields.length || row.document_type === 'pdf')}
		<div class="foot-row">
			<div class="foot">
				<RowChips
					{row}
					{fields}
					{rows}
					{editMode}
					compact
					pick="filled"
					onEdit={(r, f, a) => editors?.edit(r, f, a)}
					onTags={(r, a) => editors?.tags(r, a)}
				/>
			</div>
			{#if row.document_type === 'pdf'}
				<span class="doc-type" title="PDF"><PdfIcon size={16} /></span>
			{/if}
		</div>
	{/if}
</div>

<style>
	/* a flat tile: one faint fill, no border, a touch darker on hover */
	.card {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: calc(8px * var(--view-zoom, 1));
		padding: calc(14px * var(--view-zoom, 1)) calc(14px * var(--view-zoom, 1))
			calc(12px * var(--view-zoom, 1));
		border-radius: 10px;
		background: var(--chip-bg);
		font-family: var(--font-ui);
		font-size: 13px;
		cursor: pointer;
		transition: background-color 80ms ease;
	}

	.card > * {
		zoom: var(--view-zoom, 1);
	}

	.card:hover,
	.card:focus-within {
		background: var(--chip-bg-hover);
	}

	.card:focus-visible {
		outline: none;
		background: var(--chip-bg-hover);
	}

	.card.quiet {
		gap: calc(6px * var(--view-zoom, 1));
		padding: calc(15px * var(--view-zoom, 1)) calc(16px * var(--view-zoom, 1))
			calc(13px * var(--view-zoom, 1));
		border-radius: 8px;
		background: var(--quiet-card-bg, transparent);
		box-shadow: var(--quiet-card-shadow, inset 0 0 0 1px var(--color-border));
	}

	.card.quiet:hover,
	.card.quiet:focus-within,
	.card.quiet:focus-visible {
		background: linear-gradient(var(--chip-bg), var(--chip-bg)), var(--quiet-card-bg, transparent);
	}

	.card.quiet.project {
		background: var(--chip-bg);
		box-shadow: none;
	}

	.card.quiet.project:hover,
	.card.quiet.project:focus-visible {
		background: var(--chip-bg-hover);
	}

	.card.quiet.project .text {
		color: var(--color-ui-muted);
	}

	.project-icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		height: 20px;
		font-size: 14px;
		color: var(--color-ui-muted);
	}

	.quiet-chip {
		flex-shrink: 0;
		padding: 1px 8px;
		border-radius: 999px;
		background: var(--chip-bg-hover);
		font-size: 11.5px;
	}

	.quiet .head {
		min-height: 0;
	}

	.quiet.untitled .head {
		display: contents;
	}

	.quiet.untitled .name {
		display: none;
	}

	.quiet .name {
		font-size: 15px;
		font-weight: 400;
		color: var(--color-text-secondary);
	}

	.quiet .name-text {
		display: block;
	}

	.quiet:not(.done, .project) .name-text::first-letter {
		text-decoration: underline;
		text-decoration-thickness: 1px;
		text-underline-offset: 3px;
	}

	.quiet .text {
		font-size: 13px;
		line-height: 1.55;
		color: var(--color-text-secondary);
		white-space: pre-line;
	}

	.quiet .body:not(.flow, .brief) {
		height: 81px;
	}

	.quiet .body:not(.flow, .brief) .text {
		-webkit-line-clamp: 4;
		line-clamp: 4;
	}

	.quiet .image + .text {
		margin-top: 10px;
	}

	.quiet .body.flow .text {
		-webkit-line-clamp: 8;
		line-clamp: 8;
	}

	.quiet .card-btn {
		position: absolute;
		top: 10px;
		right: 10px;
		width: 24px;
		height: 24px;
		margin: 0;
		background: var(--color-surface);
	}

	.quiet .side-btn {
		top: auto;
		bottom: 10px;
	}

	.quiet.slim .side-btn {
		top: 10px;
		bottom: auto;
	}

	.quiet.slim .card-btn ~ .side-btn,
	.quiet.slim.sunny .side-btn {
		right: 38px;
	}

	.quiet.sunny .head {
		padding-right: 24px;
	}

	.today-btn.on {
		opacity: 1;
	}

	.today-btn.on :global(circle) {
		fill: currentColor;
	}

	.quiet:not(:hover, :focus-within) .today-btn.on {
		background: none;
	}

	.today-fixed {
		position: absolute;
		top: 10px;
		right: 10px;
		display: grid;
		place-items: center;
		width: 24px;
		height: 24px;
	}

	.quiet-foot {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-top: auto;
		padding-top: 5px;
		font-size: 12px;
		line-height: 16px;
		color: var(--color-ui-muted);
	}

	.quiet-where {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.quiet-where > span + span {
		margin-left: 8px;
	}

	.quiet-emoji {
		margin-right: 5px;
		font-size: 11px;
	}

	.cloud {
		margin-left: 5px;
	}

	.cloud :global(svg) {
		vertical-align: -2px;
	}

	.quiet-pdf {
		display: flex;
		flex-shrink: 0;
	}

	.quiet-date {
		flex-shrink: 0;
	}

	.head {
		display: flex;
		align-items: flex-start;
		gap: 10px;
		min-height: 22px;
	}

	.check {
		flex: 0 0 auto;
		margin-top: 2px;
		display: inline-flex;
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.box {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 16px;
		height: 16px;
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

	.check.inert {
		cursor: default;
	}

	.check.status {
		cursor: pointer;
	}

	.check.inert .box {
		border-color: var(--color-border);
		opacity: 0.55;
	}

	.check.done .box {
		background: var(--color-accent);
		border-color: var(--color-accent);
		color: #fff;
	}

	.card.done .name {
		color: var(--color-ui-muted);
		text-decoration: line-through;
		text-decoration-color: var(--color-border);
	}

	.name {
		flex: 0 1 auto;
		min-width: 0;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 3;
		overflow: hidden;
		overflow-wrap: anywhere;
		font-size: 14px;
		line-height: 20px;
		letter-spacing: -0.005em;
		color: var(--color-text-primary);
	}

	.name :global(mark),
	.text :global(mark) {
		background: var(--search-mark-bg, rgba(255, 200, 0, 0.35));
		color: inherit;
		border-radius: 2px;
	}

	.head-shared {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
		height: 20px;
	}

	.card-btn {
		flex: 0 0 auto;
		margin-left: auto;
		margin-top: 0;
		margin-right: -4px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 20px;
		height: 20px;
		padding: 0;
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
		opacity: 0;
		transition:
			opacity 80ms ease,
			background-color 80ms ease;
	}

	.card:hover .card-btn,
	.card:focus-within .card-btn {
		opacity: 1;
	}

	.card-btn:hover {
		color: var(--color-text-primary);
	}

	/* the preview: a fixed-height window so cards line up, image or a few lines of prose */
	.body {
		height: 60px;
		overflow: hidden;
		border-radius: 6px;
	}

	.image {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
		pointer-events: none;
		user-select: none;
	}

	/* masonry: the window opens up to what the note has, an image at its own shape */
	.body.flow {
		height: auto;
	}

	.body.flow .image {
		height: auto;
		max-height: 240px;
	}

	.body.flow .text {
		-webkit-line-clamp: 6;
		line-clamp: 6;
	}

	/* board: a glance at the prose, the image kept short so the column still reads as a list */
	.body.brief {
		height: auto;
	}

	.body.brief .image {
		height: auto;
		max-height: 120px;
	}

	.body.brief .text {
		-webkit-line-clamp: 2;
		line-clamp: 2;
	}

	.text {
		margin: 0;
		font-size: 12.5px;
		line-height: 1.6;
		color: var(--color-ui-muted);
		display: -webkit-box;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
		overflow: hidden;
		word-break: break-word;
	}

	.text.empty {
		color: var(--color-ui-muted);
		font-style: italic;
	}

	/* one field per line, read top to bottom; the fields still unset share one wrapping row
	   under the preview, so the card gives up a single line for them, not one each */
	.foot-row {
		display: flex;
		align-items: flex-end;
		gap: 6px;
		min-width: 0;
	}

	.foot-row:has(> .foot:empty):not(:has(> .doc-type)) {
		display: none;
	}

	.doc-type {
		display: flex;
		flex-shrink: 0;
		margin-left: auto;
		color: var(--color-ui-muted);
	}

	.foot {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 5px;
		min-width: 0;
		max-width: 100%;
	}

	.empties {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px 6px;
		max-width: 100%;
	}

	.foot:empty,
	.empties:empty {
		display: none;
	}

	.foot :global(.value.date:not(.chip)) {
		min-width: 0;
		justify-content: flex-start;
	}

	.card:is(.card, .quiet, .project):focus-visible {
		box-shadow: inset 0 0 0 1.5px var(--focus-ring);
	}
</style>
