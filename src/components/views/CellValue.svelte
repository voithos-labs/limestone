<script lang="ts">
	import { Square } from '@lucide/svelte';
	import { tagIcon } from '#lib/views/filterDisplay.js';
	import type { ViewField, MemberRow } from '#lib/models/View.svelte.js';
	import { isBuiltinUnit, isStatusField } from '#lib/models/View.svelte.js';
	import { statusOf } from '#lib/views/fieldValue.js';
	import type { Source } from '#lib/models/Source.js';
	import {
		rawStatefulValue,
		statefulValue,
		rawArrayValue,
		valueFor,
		folderDir,
		sourceName
	} from '#lib/views/fieldValue.js';
	import FolderCrumb from './FolderCrumb.svelte';
	import Pill from './Pill.svelte';
	import Avatar from '../ui/Avatar.svelte';
	import { readPerson } from '#lib/views/people.js';

	let {
		field,
		row,
		sources = [],
		tags = [],
		brief = false
	}: {
		field: ViewField;
		row: MemberRow;
		sources?: Source[];
		tags?: string[];
		brief?: boolean;
	} = $props();
</script>

{#if field.type === 'boolean'}
	{@const on = rawStatefulValue(row, field) === true}
	<span class="bool" class:on>
		{#if on}<Square size={15} strokeWidth={2} fill="currentColor" />{:else}<Square
				size={15}
				strokeWidth={2}
			/>{/if}
	</span>
{:else if field.type === 'select'}
	{@const v = isStatusField(field) ? statusOf(row, field) : statefulValue(row, field)}
	{#if v}<Pill {field} value={v} />{:else}<span class="muted">—</span>{/if}
{:else if field.type === 'multiselect'}
	{@const arr = rawArrayValue(row, field)}
	{#if arr.length}
		<span class="pills">
			{#each arr as t (t)}<Pill {field} value={t} />{/each}
		</span>
	{:else}<span class="muted">—</span>{/if}
{:else if field.type === 'tags'}
	{#if tags.length}
		<span class="pills">
			{#each tags as t (t)}{@const TagIcon = tagIcon(t)}<span
					class="tag"
					class:builtin={isBuiltinUnit(`tag:${t}`)}
				>
					<TagIcon size={11} />{t}
				</span>{/each}
		</span>
	{:else}<span class="muted">—</span>{/if}
{:else if field.type === 'person'}
	{@const who = readPerson(rawStatefulValue(row, field))}
	{#if who}
		<span class="person">
			<Avatar seed={who.seed} name={who.name} size={18} />
			{#if !brief}<span class="person-name">{who.name}</span>{/if}
		</span>
	{:else}<span class="muted">—</span>{/if}
{:else if field.type === 'folder'}
	<FolderCrumb dir={folderDir(row.rel_path)} rootLabel={sourceName(sources, row.source_id)} />
{:else}
	{valueFor(field, row)}
{/if}

<style>
	.muted {
		color: var(--color-ui-dulled);
	}

	.person {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}

	.person-name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.bool {
		display: flex;
		align-items: center;
		justify-content: flex-start;
		height: var(--row-h);
		color: var(--color-ui-dulled);
		transition: color 120ms ease;
	}

	.bool.on {
		color: var(--color-accent);
	}

	.pills {
		display: inline-flex;
		gap: 4px;
		overflow: hidden;
		vertical-align: middle;
	}

	.tag {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		gap: 3px;
		height: 18px;
		padding: 0 9px 0 6px;
		border-radius: 999px;
		background: var(--chip-bg);
		color: var(--color-ui-dulled);
		font-size: 11px;
		white-space: nowrap;
	}

	.tag.builtin :global(svg) {
		color: var(--color-accent);
		opacity: 1;
	}

	.tag :global(svg) {
		opacity: 0.7;
	}
</style>
