<script lang="ts">
	/**
	 * what aragonite draws for a [[wikilink]] in a note.
	 *
	 * It shows the link's alias, or the note and heading it points to, with a dashed underline when
	 * no note has that name and a dotted one when the note was deleted. Clicking it is wikilinks.ts's
	 * job, so this only draws.
	 */

	import type { WidgetProps } from '@voithos-labs/aragonite/plugin';
	import { linkIndex, resolveWikiLink, type WikiTarget } from '#lib/services/links.svelte.js';

	let { data }: WidgetProps<WikiTarget> = $props();

	const label = $derived(
		data.alias ??
			(data.fragment
				? data.target
					? `${data.target} > ${data.fragment}`
					: data.fragment
				: data.target)
	);

	let el: HTMLElement | null = $state(null);
	let unresolved = $state(false);
	let deleted = $state(false);

	$effect(() => {
		linkIndex.version;
		const target = data.target;
		const sourceId = el?.closest('[data-source-id]')?.getAttribute('data-source-id');
		if (!sourceId || !target) return;
		let live = true;
		resolveWikiLink(sourceId, target).then((hit) => {
			if (!live) return;
			unresolved = hit === null;
			deleted = !!hit?.deleted;
		});
		return () => {
			live = false;
		};
	});
</script>

<span bind:this={el} class="wikilink" class:unresolved class:deleted>
	{label}
</span>

<style>
	.wikilink {
		color: var(--color-accent);
		text-decoration: underline;
		text-decoration-color: var(--accent-a30);
		text-underline-offset: 0.15em;
		cursor: pointer;
	}

	.wikilink.unresolved {
		color: var(--md-unresolved-color);
		text-decoration-style: dashed;
	}

	.wikilink.deleted {
		opacity: 0.6;
		text-decoration-style: dotted;
	}
</style>
