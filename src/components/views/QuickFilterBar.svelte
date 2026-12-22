<script lang="ts">
	import { untrack } from 'svelte';
	import { ChevronDown } from '@lucide/svelte';
	import Menu from '../ui/Menu.svelte';
	import { tagIcon } from '#lib/views/filterDisplay.js';
	import type View from '#lib/models/View.svelte.js';
	import type { ViewFace, ViewField } from '#lib/models/View.svelte.js';
	import { fieldLabel } from '#lib/views/fieldValue.js';
	import { onSourceReconciled } from '#lib/models/Source.js';

	let { view, face, field }: { view: View; face: ViewFace; field: ViewField } = $props();

	type Chip = { value: string; label: string; n: number };
	let chips: Chip[] = $state([]);
	const selected = $derived((view.state.quick_value as string | undefined) ?? null);
	let total = $state(0);
	let open = $state(false);
	let anchor: HTMLElement | null = $state(null);
	const current = $derived(chips.find((c) => c.value === selected) ?? null);
	const items = $derived([
		{ value: '', label: 'All', hint: String(total) },
		{ kind: 'divider' as const },
		...chips.map((c) => ({
			value: c.value,
			label: c.label,
			hint: String(c.n),
			icon: field.type === 'tags' ? tagIcon(c.value) : undefined
		}))
	]);

	export async function load() {
		try {
			total = await view.countMembers({ face });
			const counts = await view.countValues(field, { face });
			const options = ((field.config?.options ?? []) as { value: string }[]).map((o) => o.value);
			const rank = (v: string) => {
				const i = options.indexOf(v);
				return i < 0 ? options.length : i;
			};
			chips = counts
				.map((c) => ({
					value: c.value,
					label: field.type === 'boolean' ? (c.value === '1' ? 'yes' : 'no') : c.label,
					n: c.n
				}))
				.sort((a, b) =>
					field.type === 'select'
						? rank(a.value) - rank(b.value)
						: b.n - a.n || a.label.localeCompare(b.label)
				);
			if (selected && !chips.some((c) => c.value === selected)) view.state.quick_value = null;
		} catch (e) {
			console.error('quick filter values failed', e);
		}
	}

	$effect(() => {
		void field.id;
		void view.subfolder;
		void view.filter;
		void face.additive_filter;
		untrack(load);
	});
	$effect(() => onSourceReconciled(load));
</script>

{#if chips.length > 0}
	<button
		class="chip"
		class:on={!!current}
		type="button"
		title="Filter by {fieldLabel(field)}"
		bind:this={anchor}
		onclick={() => (open = !open)}
	>
		{current?.label ?? 'All'}
		<span class="n">{current?.n ?? total}</span>
		<ChevronDown size={12} strokeWidth={2} />
	</button>
	<Menu
		bind:open
		{anchor}
		{items}
		selected={selected ?? ''}
		onSelect={(v) => {
			view.state.quick_value = v || null;
			open = false;
		}}
		minWidth={170}
	/>
{/if}

<style>
	.chip {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		gap: 4px;
		height: 28px;
		padding: 0 4px 0 8px;
		border: none;
		background: transparent;
		font-family: var(--font-ui);
		font-size: 13px;
		line-height: 1.45;
		color: var(--color-ui-muted);
		cursor: pointer;
		transition: color 100ms ease;
	}

	.chip:hover {
		color: var(--color-text-secondary);
	}

	.chip.on {
		color: var(--color-accent);
	}

	.chip :global(svg) {
		flex-shrink: 0;
	}

	.n {
		margin-left: 2px;
		font-size: 10.5px;
		opacity: 0.75;
	}
</style>
