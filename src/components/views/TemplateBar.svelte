<script lang="ts">
	import { fly } from 'svelte/transition';
	import type View from '#lib/models/View.svelte.js';
	import { applyProjectTemplate, PROJECT_TEMPLATES, settingUp } from '#lib/views/project.svelte.js';

	let { view, onCancel }: { view: View; onCancel: () => void } = $props();

	const picked = $derived(settingUp.get(view.id));

	function pick(id: string) {
		if (id === picked) return;
		applyProjectTemplate(view, id);
		settingUp.set(view.id, id);
	}
</script>

<div class="dock">
	<div
		class="bar"
		role="toolbar"
		aria-label="Project template"
		transition:fly={{ y: 12, duration: 150 }}
	>
		{#each PROJECT_TEMPLATES as t (t.id)}
			<button
				class="template"
				class:on={t.id === picked}
				type="button"
				title={t.hint}
				aria-label={t.label}
				aria-pressed={t.id === picked}
				onclick={() => pick(t.id)}
			>
				<t.icon size={15} strokeWidth={1.75} />
				<span class="label">{t.label}</span>
			</button>
		{/each}
		<span class="split"></span>
		<button
			class="template"
			type="button"
			title="Your notes stay where they are"
			onclick={onCancel}
		>
			Cancel
		</button>
		<button class="done" type="button" onclick={() => settingUp.delete(view.id)}>Done</button>
	</div>
</div>

<style>
	.dock {
		container-type: inline-size;
		position: absolute;
		right: 0;
		bottom: 20px;
		left: 0;
		z-index: 11;
		display: flex;
		justify-content: center;
		pointer-events: none;
	}

	.bar {
		display: flex;
		align-items: center;
		gap: 2px;
		box-sizing: border-box;
		height: 44px;
		padding: 0 8px;
		border-radius: 999px;
		background: linear-gradient(var(--chip-bg), var(--chip-bg)) var(--color-surface);
		box-shadow: var(--menu-shadow);
		font-family: var(--font-ui);
		font-size: 13px;
		pointer-events: auto;
	}

	.template,
	.done {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		flex-shrink: 0;
		height: 28px;
		padding: 0 12px;
		border: none;
		border-radius: 999px;
		background: transparent;
		color: var(--color-ui-muted);
		font: inherit;
		white-space: nowrap;
		cursor: pointer;
	}

	.template:hover,
	.template.on {
		color: var(--color-text-primary);
	}

	.template.on {
		background: var(--chip-bg-hover);
	}

	.split {
		flex-shrink: 0;
		width: 1px;
		height: 16px;
		margin: 0 6px;
		background: var(--color-border);
	}

	.done {
		background: var(--color-accent);
		color: var(--color-accent-contrast);
	}

	.done:hover {
		filter: brightness(1.08);
	}

	@container (max-width: 680px) {
		.label {
			display: none;
		}
	}
</style>
