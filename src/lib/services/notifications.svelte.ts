import { load, type Store } from '@tauri-apps/plugin-store';
import { Bell } from '@lucide/svelte';
import { appSettings } from '#lib/models/Settings.svelte.js';
import { mark, toasts } from '#lib/overlays.svelte.js';
import { fetchNotices, onNotices, sendNoticesRead, type CloudNotice } from './cloud.js';

export interface Notification {
	id: string;
	account: string | null;
	kind: string;
	title: string;
	actor: { id: string; name: string | null } | null;
	source_id: string | null;
	document_id: string | null;
	folder_id: string | null;
	at: string;
	read_at: string | null;
}

const SERVER = 'server:';
const TOAST_MS = 8000;

function fromCloud(n: CloudNotice, account: string): Notification {
	return {
		id: `${SERVER}${n.id}`,
		account,
		kind: n.kind,
		title: n.title,
		actor: n.actor,
		source_id: n.source_id,
		document_id: n.document_id,
		folder_id: n.folder_id,
		at: n.created_at,
		read_at: n.read_at
	};
}

function serverId(n: Notification): number {
	return Number(n.id.slice(SERVER.length));
}

export function describe(n: Notification): string {
	const who = n.actor?.name || 'Someone';
	if (n.kind === 'assigned') return `${who} assigned this to you`;
	if (n.kind === 'shared') return `${who} shared this with you`;
	return who;
}

export function linkTo(n: Notification): string | null {
	if (!n.source_id) return null;
	if (n.document_id) return `limestone://note/${n.document_id}`;
	return n.folder_id ? `limestone://project/${n.folder_id}` : null;
}

function senders(from: Notification[]): string {
	const names = [...new Set(from.map((n) => n.actor?.name || 'someone'))];
	if (names.length > 2) return `From ${names[0]}, ${names[1]} and others`;
	return `From ${names.join(' and ')}`;
}

class Notifications {
	open = $state(false);
	openNote: ((n: Notification) => void) | null = null;
	entries = $state<Notification[]>([]);
	older = $state<Notification[]>([]);
	unread = $state(0);
	more = $state(false);
	private account: string | null = null;
	private store: Store | null = null;
	private running: Promise<void> | null = null;
	private again = false;
	private paging = false;

	async start(): Promise<void> {
		this.store = await load('notifications.json');
		this.account = (await this.store.get<string>('account')) ?? null;
		this.unread = (await this.store.get<number>('unread')) ?? 0;
		this.entries = (await this.store.get<Notification[]>('entries')) ?? [];
	}

	private async save(): Promise<void> {
		if (!this.store) return;
		await this.store.set('account', this.account);
		await this.store.set('unread', this.unread);
		await this.store.set('entries', $state.snapshot(this.entries));
		await this.store.save();
	}

	refresh(): Promise<void> {
		if (this.running) {
			this.again = true;
			return this.running;
		}
		this.running = this.pull()
			.catch((e) => console.error('could not refresh notifications', e))
			.finally(() => {
				this.running = null;
				if (!this.again) return;
				this.again = false;
				void this.refresh();
			});
		return this.running;
	}

	private async pull(): Promise<void> {
		const page = await fetchNotices();
		if (!page) return;
		if (page === 'signed-out') {
			if (!this.account) return;
			this.account = null;
			this.entries = [];
			this.older = [];
			this.unread = 0;
			this.more = false;
			this.open = false;
			return this.save();
		}

		const known = this.account === page.account;
		const held = known ? this.entries : [];
		const readHere = new Map(held.map((n) => [n.id, n.read_at]));
		const unsent: number[] = [];
		const next = page.notifications.map((row) => {
			const n = fromCloud(row, page.account);
			const read = readHere.get(n.id);
			if (n.read_at || !read) return n;
			unsent.push(row.id);
			return { ...n, read_at: read };
		});
		const latest = Math.max(0, ...held.map(serverId));
		const fresh = known ? next.filter((n) => !n.read_at && serverId(n) > latest) : [];

		this.account = page.account;
		this.entries = next;
		this.older = [];
		this.more = page.more;
		this.unread = Math.max(0, page.unread - unsent.length);
		await this.save();
		const quiet = appSettings?.get<boolean>('general.notification_toasts') === false;
		if (fresh.length && !this.open && !quiet) this.toast(fresh);
		if (unsent.length) await sendNoticesRead(unsent);
	}

	private toast(fresh: Notification[]): void {
		const show = { label: 'Show', run: () => (this.open = true) };
		if (fresh.length > 1) {
			toasts.push(`${fresh.length} new notifications. ${senders(fresh)}`, {
				variant: 'info',
				timeout: TOAST_MS,
				icon: Bell,
				action: show
			});
			return;
		}
		const [n] = fresh;
		toasts.push(`${mark('note', n.title || 'Untitled')}. ${describe(n)}`, {
			variant: 'info',
			timeout: TOAST_MS,
			person: n.actor ?? { id: '', name: null },
			action: linkTo(n) ? { label: 'Open', run: () => this.openNote?.(n) } : show
		});
	}

	async loadOlder(): Promise<void> {
		const last = this.older.at(-1) ?? this.entries.at(-1);
		if (this.paging || !this.more || !last) return;
		this.paging = true;
		try {
			const page = await fetchNotices(serverId(last));
			if (!page || page === 'signed-out' || page.account !== this.account) return;
			if (last !== (this.older.at(-1) ?? this.entries.at(-1))) return;
			this.older = [...this.older, ...page.notifications.map((n) => fromCloud(n, page.account))];
			this.more = page.more;
		} catch (e) {
			console.error('could not load older notifications', e);
		} finally {
			this.paging = false;
		}
	}

	read(n: Notification): void {
		if (n.read_at) return;
		n.read_at = new Date().toISOString();
		this.unread = Math.max(0, this.unread - 1);
		this.tell([serverId(n)]);
	}

	readAll(): void {
		const now = new Date().toISOString();
		for (const n of [...this.entries, ...this.older]) n.read_at ??= now;
		this.unread = 0;
		this.tell('all');
	}

	private tell(ids: number[] | 'all'): void {
		this.save().catch((e) => console.error('could not save notifications', e));
		sendNoticesRead(ids).catch((e) => console.error('could not mark notifications read', e));
	}
}

export const notifications = new Notifications();

export function startNotifications(): () => void {
	let stop: (() => void) | null = null;
	let stopped = false;
	notifications
		.start()
		.catch((e) => console.error('could not read saved notifications', e))
		.then(() => {
			if (stopped) return;
			stop = onNotices(() => void notifications.refresh());
			void notifications.refresh();
		});
	return () => {
		stopped = true;
		stop?.();
	};
}
