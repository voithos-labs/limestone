import { cloudStatus, type Person } from '#lib/services/cloudStatus.svelte.js';

export const ME = '@me';

export interface PersonRef {
	key: string;
	name: string;
	seed: string;
	stored: string;
}

const STORED = /^(.*?)\s*<([^<>\s]+)>$/;

function everyone(): Person[] {
	return [...cloudStatus.shares.values()].flatMap((s) => [
		s.owner,
		...s.grants.map((g) => ({ id: g.user_id, name: g.name, email: g.email }))
	]);
}

const sameEmail = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function personOf(p: Person): PersonRef {
	const name = p.name?.trim() || p.email;
	if (!p.id) return { key: p.email.toLowerCase(), name, seed: p.email, stored: p.email };
	const plain = name.replace(/[<>]/g, '').trim();
	return { key: p.id, name, seed: p.id, stored: `${plain} <${p.id}>` };
}

export function readPerson(value: unknown): PersonRef | null {
	if (typeof value !== 'string' || !value.trim()) return null;
	const raw = value.trim();
	if (raw === ME) {
		const me = myself();
		return me ? personOf(me) : null;
	}
	const [, name, id] = raw.match(STORED) ?? [];
	const known = everyone().filter((p) => (id ? p.id === id : sameEmail(p.email, raw)));
	const hit = known.find((p) => p.id) ?? known[0];
	if (hit) return personOf(hit);
	if (id) return { key: id, name: name || 'Someone', seed: id, stored: raw };
	return { key: raw.toLowerCase(), name: raw, seed: raw, stored: raw };
}

export function myself(): Person | null {
	const id = cloudStatus.me;
	if (!id || !cloudStatus.signedIn) return null;
	const known = everyone().find((p) => p.id === id);
	return { id, name: known?.name || cloudStatus.name, email: known?.email ?? cloudStatus.email };
}

export function peopleFor(sourceId?: string, relPath?: string, docId?: string): PersonRef[] {
	const share = sourceId ? cloudStatus.shares.get(sourceId) : null;
	const found: Person[] = !sourceId
		? everyone()
		: share?.active
			? [
					share.owner,
					...(relPath === undefined
						? share.grants
						: cloudStatus.people(sourceId, relPath, docId)
					).map((g) => ({ id: g.user_id, name: g.name, email: g.email }))
				]
			: [];
	const me = myself();
	const out = new Map<string, PersonRef>();
	for (const p of me ? [me, ...found] : found) {
		const ref = personOf(p);
		if (!out.has(ref.key)) out.set(ref.key, ref);
	}
	return [...out.values()];
}

export function personMatch(value: unknown): { id: string | null; texts: string[] } | null {
	const ref = readPerson(value);
	if (!ref) return null;
	const id = ref.stored.match(STORED)?.[2] ?? null;
	const emails = id
		? [...everyone(), ...(myself() ? [myself()!] : [])]
				.filter((p) => p.id === id && p.email)
				.map((p) => p.email.toLowerCase())
		: [ref.key];
	return { id, texts: [...new Set(emails)] };
}
