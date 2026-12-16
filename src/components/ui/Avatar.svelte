<script lang="ts">
	let { seed, name, size = 30 }: { seed: string; name: string; size?: number } = $props();

	const FACES = [
		{ family: 'var(--font-ui)', weight: 700, scale: 1, grid: 1, drop: 0 },
		{ family: 'var(--font-mono)', weight: 800, scale: 1, grid: 1, drop: 0 },
		{ family: "'Merriweather', var(--font-ui)", weight: 900, scale: 1, grid: 1, drop: 0 },
		{ family: "'Gaegu', var(--font-ui)", weight: 700, scale: 1.25, grid: 1, drop: 0 },
		{ family: "'Rye', var(--font-ui)", weight: 400, scale: 0.95, grid: 1, drop: 0 },
		{ family: "'Redaction 50', var(--font-ui)", weight: 700, scale: 1.1, grid: 1, drop: 0 },
		{
			family: "'Manufacturing Consent', var(--font-ui)",
			weight: 400,
			scale: 1.2,
			grid: 1,
			drop: 0
		},
		{ family: "'Silkscreen', var(--font-ui)", weight: 700, scale: 1.25, grid: 8, drop: 0 }
	];

	const letter = $derived([...name.trim()][0]?.toUpperCase() ?? '?');
	const hash = $derived.by(() => {
		let h = 2166136261;
		for (const ch of `${seed}:${letter}`) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619);
		return h >>> 0;
	});
	const hue = $derived(hash % 360);
	const face = $derived(FACES[(hash >>> 9) % FACES.length]);
	const fontSize = $derived(
		Math.max(face.grid, Math.round((size * 0.5 * face.scale) / face.grid) * face.grid)
	);
</script>

<span
	class="avatar"
	style:--hue={hue}
	style:width="{size}px"
	style:height="{size}px"
	style:border-radius="{Math.round(size * 0.22)}px"
	style:font-size="{fontSize}px"
	style:padding-top="{Math.round(fontSize * face.drop)}px"
	style:font-family={face.family}
	style:font-weight={face.weight}
	aria-hidden="true"
>
	{letter}
</span>

<style>
	.avatar {
		--tone: hsl(var(--hue) 65% 50%);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		box-sizing: border-box;
		background: color-mix(in srgb, var(--tone) 18%, transparent);
		color: color-mix(in srgb, var(--tone) 65%, var(--color-text-primary));
		line-height: 1;
		user-select: none;
	}
</style>
