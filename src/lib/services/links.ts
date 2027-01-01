import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import Doc from '#lib/models/Doc.js';
import View from '#lib/models/View.svelte.js';
import { folderId } from '#lib/models/Folder.js';
import type Session from '#lib/models/Session.svelte.js';
import { reportError, settingsRequest, toasts } from '#lib/overlays.svelte.js';
import { cloudAccount, syncSharesNow } from './cloud.js';
import { cloudStatus } from './cloudStatus.svelte.js';
import { select } from './db.js';

const LINK = /^limestone:\/\/(note|project)\/([A-Za-z0-9._-]{1,128})\/?$/;
const ARRIVAL_MS = 15_000;
const CHECK_MS = 500;

let latest = 0;

async function show(session: Session, kind: string, id: string, side: boolean): Promise<boolean> {
	if (kind === 'note') {
		const [row] = await select<{ id: string }>(
			`SELECT id FROM documents WHERE id = ?1 AND deleted_at IS NULL`,
			[id]
		);
		if (!row) return false;
		const doc = await Doc.load(id);
		(side ? session.active.beside() : session.active).openDoc(doc);
		return true;
	}
	const saved = (await View.listSaved()).find((v) => v.id === id);
	if (saved) {
		session.active.openView(saved);
		return true;
	}
	for (const [sourceId, share] of cloudStatus.shares) {
		const root = share.roots.find((r) => r.folder_id === id);
		if (!root) continue;
		const name = root.path.split('/').pop() || 'Shared';
		session.active.openView(await View.forPlace(folderId(sourceId, root.path), name));
		return true;
	}
	return false;
}

export async function openLink(session: Session, url: string, side = false): Promise<void> {
	const [, kind, id] = LINK.exec(url) ?? [];
	if (!kind) return;
	const turn = ++latest;
	if (await show(session, kind, id, side)) return;

	const account = await cloudAccount();
	if (!account) {
		toasts.push(`Sign in to open this ${kind}, then use the link again.`, {
			variant: 'info',
			action: { label: 'Sign in', run: () => settingsRequest.open('account') }
		});
		return;
	}
	const looking = toasts.push(`Looking for the ${kind} you opened…`, {
		variant: 'info',
		sticky: true
	});
	try {
		void syncSharesNow();
		for (const until = Date.now() + ARRIVAL_MS; Date.now() < until;) {
			await new Promise((done) => setTimeout(done, CHECK_MS));
			if (turn !== latest || (await show(session, kind, id, side))) return;
		}
	} finally {
		toasts.dismiss(looking);
	}
	session.active.openShared();
	toasts.push(
		`That ${kind} isn't available to ${account.email}. It may be shared with another address, or not shared any more.`,
		{ variant: 'info', timeout: 10_000 }
	);
}

export function openLinks(session: Session): () => void {
	const take = () =>
		invoke<string | null>('take_opened_link')
			.then((url) => (url ? openLink(session, url) : undefined))
			.catch((e) => reportError(e, "The link couldn't be opened."));
	const unlisten = listen('link-opened', take);
	void unlisten.then(take);
	return () => void unlisten.then((stop) => stop());
}
