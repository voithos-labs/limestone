import { load, type Store } from '@tauri-apps/plugin-store';
import { equal, mergeKeys } from '#lib/services/sync.js';

type Entries = Record<string, unknown>;

interface Block {
	entries: Entries;
	base: Entries;
	rev: number;
}

export interface RemotePlan {
	read(): Promise<{ config: Entries; rev: number } | null>;
	write(config: Entries, rev: number): Promise<number | null>;
}

const LOCAL = 'local';
const CURRENT = 'current';
const TRIES = 3;
const empty = (): Block => ({ entries: {}, base: {}, rev: 0 });

class Plan {
	private entries = $state.raw<Entries>({});
	private block = empty();
	private key = LOCAL;
	private opening: Promise<Store> | null = null;
	private last: Promise<unknown> = Promise.resolve();
	private listeners = new Set<() => void>();
	readonly days = $derived(
		JSON.stringify(
			Object.fromEntries(Object.entries(this.entries).filter(([, v]) => typeof v === 'string'))
		)
	);

	private open(): Promise<Store> {
		return (this.opening ??= load('plan.json').then(async (store) => {
			this.key = (await store.get<string>(CURRENT)) ?? LOCAL;
			this.block = (await store.get<Block>(this.key)) ?? empty();
			this.entries = this.block.entries;
			return store;
		}));
	}

	private inTurn(run: () => Promise<void>): Promise<void> {
		const next = this.last.then(run);
		this.last = next.catch(() => {});
		return next;
	}

	start(): Promise<void> {
		return this.open().then(() => {});
	}

	day(id: string): string | null {
		const value = this.entries[id];
		return typeof value === 'string' ? value : null;
	}

	use(account: string | null): Promise<void> {
		return this.inTurn(() => this.switchTo(account ?? LOCAL));
	}

	private async switchTo(key: string): Promise<void> {
		const store = await this.open();
		if (key === this.key) return;
		const block = (await store.get<Block>(key)) ?? empty();
		const local = this.key === LOCAL ? this.entries : {};
		block.entries = { ...local, ...block.entries };
		this.key = key;
		this.block = block;
		this.entries = block.entries;
		await store.set(CURRENT, key);
		await store.delete(LOCAL);
		await this.save(store);
	}

	set(id: string, value: string | null): Promise<void> {
		return this.inTurn(async () => {
			await this.open();
			const { [id]: _, ...rest } = this.entries;
			await this.change(value ? { ...rest, [id]: value } : rest);
		});
	}

	rename(ids: Record<string, string>): Promise<void> {
		return this.inTurn(async () => {
			await this.open();
			if (!Object.keys(this.entries).some((id) => ids[id])) return;
			await this.change(
				Object.fromEntries(Object.entries(this.entries).map(([id, v]) => [ids[id] ?? id, v]))
			);
		});
	}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private async change(next: Entries): Promise<void> {
		const before = this.entries;
		this.entries = next;
		try {
			await this.save(await this.open());
		} catch (e) {
			if (this.entries === next) this.entries = before;
			throw e;
		}
		for (const listener of this.listeners) listener();
	}

	private async save(store: Store): Promise<void> {
		this.block = { ...this.block, entries: this.entries };
		await store.set(this.key, this.block);
		await store.save();
	}

	async sync(remote: RemotePlan, full: boolean): Promise<void> {
		const store = await this.open();
		const key = this.key;
		if (key === LOCAL || (!full && equal(this.entries, this.block.base))) return;
		for (let tries = 0; tries < TRIES; tries++) {
			const theirs = await remote.read();
			if (!theirs || key !== this.key) return;
			const sent = this.entries;
			const merged = mergeKeys(sent, this.block.base, theirs.config);
			const same = equal(merged, theirs.config);
			const rev = same ? theirs.rev : await remote.write(merged, theirs.rev);
			if (key !== this.key) return;
			if (rev === null) continue;
			this.entries = mergeKeys(this.entries, sent, merged);
			this.block = { entries: this.entries, base: merged, rev };
			return this.save(store);
		}
	}
}

export const plan = new Plan();

export function takePlanned(properties: Record<string, unknown>): {
	properties: Record<string, unknown>;
	planned: string | null;
} {
	const views = properties.views as Record<string, Record<string, unknown>> | undefined;
	if (!views?.todo || !('scheduled' in views.todo)) return { properties, planned: null };
	const { scheduled, ...todo } = views.todo;
	return {
		properties: { ...properties, views: { ...views, todo } },
		planned: typeof scheduled === 'string' ? scheduled : null
	};
}
