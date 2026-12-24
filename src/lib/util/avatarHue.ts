export function avatarHash(seed: string, name: string): number {
	const letter = [...name.trim()][0]?.toUpperCase() ?? '?';
	let h = 2166136261;
	for (const ch of `${seed}:${letter}`) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619);
	return h >>> 0;
}

export const avatarHue = (seed: string, name: string): number => avatarHash(seed, name) % 360;
