<script lang="ts">
	import { Users } from '@lucide/svelte';
	import { cloudStatus, type Sharing } from '#lib/services/cloudStatus.svelte.js';
	import Avatar from './Avatar.svelte';

	let { sharing, size = 14 }: { sharing: Sharing | null; size?: number } = $props();

	const MAX_NAMES = 3;
	const label = $derived.by(() => {
		if (!sharing) return '';
		if (sharing.owner) return `Shared by ${sharing.owner.name || sharing.owner.email}`;
		const names = [
			...new Set(
				sharing.people.filter((p) => p.user_id !== cloudStatus.me).map((p) => p.name || p.email)
			)
		];
		if (names.length > MAX_NAMES)
			return `Shared with ${names.slice(0, MAX_NAMES - 1).join(', ')} and ${names.length - MAX_NAMES + 1} more`;
		return `Shared with ${new Intl.ListFormat('en').format(names)}`;
	});
</script>

{#if sharing}
	<span class="shared-mark" title={label} role="img" aria-label={label}>
		{#if sharing.owner}
			<Avatar
				seed={sharing.owner.id ?? sharing.owner.email}
				name={sharing.owner.name || sharing.owner.email}
				size={size + 2}
			/>
		{:else}
			<Users {size} strokeWidth={1.75} />
		{/if}
	</span>
{/if}

<style>
	.shared-mark {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		color: var(--color-ui-muted);
		pointer-events: auto;
	}
</style>
