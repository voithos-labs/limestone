import { SvelteMap, SvelteSet } from 'svelte/reactivity';

export type SyncPhase = 'syncing' | 'synced' | 'offline' | 'error' | 'unconfirmed' | 'stopped';
export type SyncKind = 'none' | 'local' | 'paused' | 'syncing' | 'synced' | 'attention';

export interface SourceSync {
	phase: SyncPhase;
	at: number | null;
	stuck: string[];
	note: string;
}

export interface SyncSummary {
	kind: SyncKind;
	label: string;
}

class CloudStatus {
	signedIn = $state(false);
	expired = $state(false);
	readonly synced = new SvelteSet<string>();
	readonly sources = new SvelteMap<string, SourceSync>();

	private set(id: string, phase: SyncPhase, more: Partial<SourceSync> = {}): void {
		const was = this.sources.get(id);
		this.sources.set(id, {
			at: was?.at ?? null,
			stuck: was?.stuck ?? [],
			note: '',
			...more,
			phase
		});
	}

	account(signedIn: boolean, synced: string[]): void {
		this.signedIn = signedIn;
		for (const id of [...this.synced]) if (!synced.includes(id)) this.synced.delete(id);
		for (const id of synced) this.synced.add(id);
		if (!signedIn) for (const id of [...this.sources.keys()]) this.clear(id);
	}

	changed(id: string): void {
		if (!this.signedIn || !this.synced.has(id)) return;
		if (this.sources.get(id)?.phase !== 'unconfirmed') this.set(id, 'syncing');
	}

	begin(id: string): void {
		this.set(id, 'syncing');
	}

	done(id: string, stuck: string[]): void {
		this.set(id, 'synced', { at: Date.now(), stuck });
	}

	failed(id: string, offline: boolean): void {
		this.set(id, offline ? 'offline' : 'error');
	}

	unconfirmed(id: string): void {
		this.set(id, 'unconfirmed');
	}

	stopped(id: string, note: string): void {
		this.set(id, 'stopped', { note });
	}

	clear(id: string): void {
		if (this.sources.get(id)?.phase !== 'stopped') this.sources.delete(id);
	}

	summary(sourceId: string, docId?: string): SyncSummary {
		const entry = this.sources.get(sourceId);
		if (entry?.phase === 'stopped') return { kind: 'paused', label: entry.note };
		if (!this.synced.has(sourceId)) {
			return this.signedIn
				? { kind: 'local', label: 'Only on this device' }
				: { kind: 'none', label: '' };
		}
		if (!this.signedIn) {
			const label = this.expired
				? 'You were signed out. Sign in again to keep syncing.'
				: 'Sign in to sync';
			return { kind: 'paused', label };
		}
		if (!entry) return { kind: 'syncing', label: 'Syncing…' };
		if (entry.phase === 'unconfirmed')
			return { kind: 'paused', label: 'Confirm your email to start syncing' };
		if (docId ? entry.stuck.includes(docId) : entry.stuck.length > 0) {
			const label = docId
				? 'The server turned this note down, so it is only on this device'
				: entry.stuck.length === 1
					? '1 note was turned down by the server and is only on this device'
					: `${entry.stuck.length} notes were turned down by the server and are only on this device`;
			return { kind: 'attention', label };
		}
		if (entry.phase === 'offline')
			return { kind: 'paused', label: 'Offline. Changes sync when you reconnect.' };
		if (entry.phase === 'error')
			return { kind: 'paused', label: 'Sync hit a problem. Trying again shortly.' };
		if (entry.phase === 'syncing' || entry.at === null)
			return { kind: 'syncing', label: 'Syncing…' };
		const time = new Date(entry.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
		return { kind: 'synced', label: `Synced ${time}` };
	}
}

export const cloudStatus = new CloudStatus();
