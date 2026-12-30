import { select } from '#lib/services/db.js';
import { listSources } from '#lib/models/Source.js';
import { countOptionUses, listSavedViewJSON, type ViewField } from '#lib/models/View.svelte.js';
import { folderIdPath, folderIdSource } from '#lib/models/Folder.js';
import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';

export const BIN = navigator.userAgent.includes('Windows') ? 'Recycle Bin' : 'Trash';

interface Ask {
	title: string;
	body: string;
	action?: string;
	run: () => unknown;
}

class ConfirmPrompt {
	current: Ask | null = $state.raw(null);

	ask(ask: Ask): void {
		this.current = ask;
	}

	close(): void {
		this.current = null;
	}
}

export const confirmPrompt = new ConfirmPrompt();

function usesBody(n: number | null): string {
	if (n === 0) return 'No notes are using it.';
	const notes = n === null ? 'notes' : n === 1 ? 'note' : `${n} notes`;
	return `This removes it from the ${notes} using it.`;
}

async function count(sql: string, params: unknown[]): Promise<number | null> {
	return select<{ n: number }>(sql, params)
		.then(([row]) => row?.n ?? 0)
		.catch(() => null);
}

async function projectNote(owns: (unit: string) => boolean): Promise<string> {
	const views = await listSavedViewJSON().catch(() => []);
	return views.some((v) => v.unit && owns(v.unit)) ? ' Its project layouts are deleted too.' : '';
}

export async function askDeleteOption(
	field: ViewField,
	value: string,
	run: () => unknown,
	movesTo?: string
): Promise<void> {
	const body = movesTo
		? `Its notes move to "${movesTo}".`
		: usesBody(await countOptionUses(field, value).catch(() => null));
	confirmPrompt.ask({ title: `Delete "${value}"?`, body, run });
}

export async function askDeleteTag(id: string, slug: string, run: () => unknown): Promise<void> {
	const guests = (await listSources().catch(() => []))
		.filter((s) => cloudStatus.guest(s.id))
		.map((s) => s.id);
	const n = await count(
		`SELECT COUNT(*) AS n FROM document_tags dt JOIN documents d ON d.id = dt.document_id
			WHERE dt.tag_id = ? AND d.deleted_at IS NULL
				AND d.source_id NOT IN (${guests.map(() => '?').join(', ')})`,
		[id, ...guests]
	);
	const project = await projectNote((unit) => unit === id);
	confirmPrompt.ask({ title: `Delete #${slug}?`, body: usesBody(n) + project, run });
}

export async function askDeleteFolder(id: string, name: string, run: () => unknown): Promise<void> {
	const under = `${folderIdPath(id)}/`;
	const n = await count(
		`SELECT COUNT(*) AS n FROM documents
			WHERE source_id = ? AND deleted_at IS NULL AND substr(rel_path, 1, length(?)) = ?`,
		[folderIdSource(id), under, under]
	);
	const what =
		n === 0
			? 'The folder moves'
			: `The folder and its ${n === null ? 'notes' : n === 1 ? '1 note' : `${n} notes`} move`;
	const project = await projectNote((unit) => unit === id || unit.startsWith(`${id}/`));
	confirmPrompt.ask({ title: `Delete ${name}?`, body: `${what} to the ${BIN}.${project}`, run });
}

export function askLeaveNote(sourceId: string, name: string, run: () => unknown): void {
	const body = cloudStatus.guest(sourceId)?.active
		? 'You lose access to it. The owner can share it with you again.'
		: 'This deletes the copy kept on this device.';
	confirmPrompt.ask({ title: `Remove ${name}?`, body, action: 'Remove', run });
}
