import { SvelteMap, SvelteSet } from 'svelte/reactivity';

export type SyncPhase = 'syncing' | 'synced' | 'offline' | 'error' | 'unconfirmed' | 'stopped';
export type SyncKind = 'none' | 'local' | 'paused' | 'syncing' | 'synced' | 'attention';

export type FileSync = 'ok' | 'full' | 'paused' | 'failed' | 'large';
export type StuckWhy = 'server' | 'large' | 'local' | 'denied';

export const STUCK: Record<StuckWhy, string> = {
	server: 'The server turned this note down, so it is only on this device',
	large: 'This note is too large to sync, so it is only on this device',
	local:
		'This note could not be updated on this device. Sync keeps trying: closing other apps that have it open may help.',
	denied: 'You can view this note but not change it, so your edits are only on this device'
};

export interface BlockedFile {
	path: string;
	by: string | null;
	notes: string[];
}

export interface SourceSync {
	phase: SyncPhase;
	at: number | null;
	stuck: { id: string; why: StuckWhy }[];
	files: FileSync;
	blocked: BlockedFile[];
	note: string;
}

export interface SyncSummary {
	kind: SyncKind;
	label: string;
}

export type Role = 'viewer' | 'editor';

export interface Person {
	id: string | null;
	name: string | null;
	email: string;
}

export interface ShareRoot {
	id: string;
	folder_id: string | null;
	document_id: string | null;
	path: string;
	role: Role;
	created_at: string;
}

export interface Grant extends ShareRoot {
	granted_by: string | null;
	user_id: string | null;
	name: string | null;
	email: string;
}

export interface Share {
	mine: boolean;
	active: boolean;
	owner: Person;
	editors_share: boolean;
	grants: Grant[];
	roots: ShareRoot[];
}

export interface Sharing {
	owner?: Person;
	people: Grant[];
}

export function covers(
	root: Pick<ShareRoot, 'document_id' | 'path'>,
	relPath: string,
	docId?: string
): boolean {
	if (root.document_id) return root.document_id === docId;
	return !root.path || relPath.toLowerCase().startsWith(`${root.path.toLowerCase()}/`);
}

class CloudStatus {
	signedIn = $state(false);
	expired = $state(false);
	readonly synced = new SvelteSet<string>();
	readonly sources = new SvelteMap<string, SourceSync>();
	readonly shares = new SvelteMap<string, Share>();
	me = $state<string | null>(null);
	email = $state('');
	name = $state('');
	private who: string | null = null;

	guest(sourceId: string): Share | null {
		const share = this.shares.get(sourceId);
		return share && !share.mine ? share : null;
	}

	access(sourceId: string, relPath: string, docId?: string): 'owner' | Role | 'ended' {
		const share = this.guest(sourceId);
		if (!share) return 'owner';
		const roles = share.roots.filter((r) => covers(r, relPath, docId)).map((r) => r.role);
		if (!share.active || !roles.length) return 'ended';
		return roles.includes('editor') ? 'editor' : 'viewer';
	}

	canEdit(sourceId: string, relPath: string, docId?: string): boolean {
		const access = this.access(sourceId, relPath, docId);
		return access === 'owner' || access === 'editor';
	}

	canPlace(sourceId: string, relDir: string): boolean {
		return this.canEdit(sourceId, `${relDir}/`);
	}

	canDelete(sourceId: string, relPath: string): boolean {
		if (!this.guest(sourceId)) return true;
		const dir = relPath.split('/').slice(0, -1).join('/');
		return /\.md$/i.test(relPath) && this.canPlace(sourceId, dir);
	}

	canChangeFolder(sourceId: string, path: string): boolean {
		if (!this.guest(sourceId)) return true;
		return path !== '' && this.canPlace(sourceId, path.split('/').slice(0, -1).join('/'));
	}

	noteRoot(sourceId: string, relPath: string, docId: string): ShareRoot | null {
		const roots = this.guest(sourceId)?.roots.filter((r) => covers(r, relPath, docId)) ?? [];
		return roots.length === 1 && roots[0].document_id ? roots[0] : null;
	}

	shareRoot(sourceId: string, path: string): boolean {
		return !!this.guest(sourceId)?.roots.some((r) => r.folder_id && r.path === path);
	}

	sharedPlaces(): { sourceId: string; path: string; owner: Person }[] {
		return [...this.shares]
			.filter(([, share]) => !share.mine && share.active)
			.flatMap(([sourceId, { roots, owner }]) =>
				roots
					.filter((r) => r.folder_id && r.role === 'editor')
					.map(({ path }) => ({ sourceId, path, owner }))
			);
	}

	people(sourceId: string, relPath: string, docId?: string): Grant[] {
		const grants = this.shares.get(sourceId)?.grants ?? [];
		return grants.filter((g) => covers(g, relPath, docId));
	}

	sharing(
		sourceId: string,
		relPath: string,
		docId?: string,
		within?: string | null
	): Sharing | null {
		const share = this.shares.get(sourceId);
		if (!share?.active) return null;
		const here = (root: ShareRoot) =>
			covers(root, relPath, docId) && !(within != null && covers(root, `${within}/`));
		if (!share.mine) return share.roots.some(here) ? { owner: share.owner, people: [] } : null;
		const people = share.grants.filter(here);
		return people.length ? { people } : null;
	}

	denied(sourceId: string, relPath: string, docId: string): boolean {
		const stuck = this.sources.get(sourceId)?.stuck ?? [];
		return (
			this.access(sourceId, relPath, docId) === 'viewer' &&
			stuck.some((s) => s.id === docId && s.why === 'denied')
		);
	}

	blocked(sourceId: string, docId?: string): BlockedFile[] {
		const files = this.sources.get(sourceId)?.blocked ?? [];
		return docId ? files.filter((f) => f.notes.includes(docId)) : files;
	}

	private blockedLabel(sourceId: string, files: BlockedFile[]): string {
		if (files.length > 1)
			return `Blocked ${files.length} files from other people. They aren't real images, PDFs, audio or video.`;
		const [{ path, by }] = files;
		const share = this.shares.get(sourceId);
		const from =
			by && share?.owner.id === by
				? share.owner
				: share?.grants.find((g) => by && g.user_id === by);
		const name = path
			.split(/[\\/]/)
			.pop()!
			.replace(/[\p{Cc}\p{Cf}]/gu, '');
		return `Blocked ${name} from ${from?.name || from?.email || 'someone else'}. It isn't a real image, PDF, audio or video file.`;
	}

	private set(id: string, phase: SyncPhase, more: Partial<SourceSync> = {}): void {
		const was = this.sources.get(id);
		this.sources.set(id, {
			at: was?.at ?? null,
			stuck: was?.stuck ?? [],
			files: was?.files ?? 'ok',
			blocked: was?.blocked ?? [],
			note: '',
			...more,
			phase
		});
	}

	account(who: string | null, synced: string[]): void {
		this.signedIn = who !== null;
		for (const id of [...this.synced]) if (!synced.includes(id)) this.synced.delete(id);
		for (const id of synced) this.synced.add(id);
		if (who !== null && this.who !== null && who !== this.who) this.sources.clear();
		else if (who === null) for (const id of [...this.sources.keys()]) this.clear(id);
		if (who !== null) this.who = who;
	}

	private busy(id: string): void {
		const phase = this.sources.get(id)?.phase;
		if (phase !== 'offline' && phase !== 'error') this.set(id, 'syncing');
	}

	changed(id: string): void {
		if (!this.signedIn || !this.synced.has(id)) return;
		if (this.sources.get(id)?.phase !== 'unconfirmed') this.busy(id);
	}

	begin(id: string): void {
		this.busy(id);
	}

	done(
		id: string,
		stuck: { id: string; why: StuckWhy }[],
		files: FileSync,
		blocked: BlockedFile[]
	): void {
		this.set(id, 'synced', { at: Date.now(), stuck, files, blocked });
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
		const stuck = docId ? entry.stuck.filter((s) => s.id === docId) : entry.stuck;
		if (stuck.length) {
			const label = docId
				? STUCK[stuck[0].why]
				: stuck.length === 1
					? '1 note could not sync'
					: `${stuck.length} notes could not sync`;
			return { kind: 'attention', label };
		}
		const blocked = this.blocked(sourceId, docId);
		if (blocked.length) return { kind: 'attention', label: this.blockedLabel(sourceId, blocked) };
		if (entry.phase === 'offline')
			return { kind: 'paused', label: 'Offline. Changes sync when you reconnect.' };
		if (entry.phase === 'error')
			return { kind: 'paused', label: 'Sync hit a problem. Trying again shortly.' };
		if (entry.files === 'full')
			return { kind: 'attention', label: 'Storage is full, so new files are only on this device' };
		if (entry.files === 'large')
			return {
				kind: 'attention',
				label: 'A file is over the 100 MB limit, so it is only on this device'
			};
		if (entry.files === 'paused')
			return { kind: 'paused', label: 'File sync is paused. Notes are still syncing.' };
		if (entry.files === 'failed')
			return { kind: 'paused', label: 'Some files could not sync. Trying again shortly.' };
		if (entry.phase === 'syncing' || entry.at === null)
			return { kind: 'syncing', label: 'Syncing…' };
		const time = new Date(entry.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
		return { kind: 'synced', label: `Synced ${time}` };
	}
}

export const cloudStatus = new CloudStatus();
