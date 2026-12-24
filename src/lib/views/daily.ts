import MarkdownHandle from '#lib/models/MarkdownHandle.js';
import Doc from '#lib/models/Doc.js';
import Folder, { folderId, folderIdPath, folderIdSource } from '#lib/models/Folder.js';
import { creationSource, listSources, sourceName, type Source } from '#lib/models/Source.js';
import { appSettings } from '#lib/models/Settings.svelte.js';
import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
import { select } from '#lib/services/db.js';
import { isoDay } from '#lib/views/journalDays.svelte.js';
import { moveAllInto } from '#lib/views/move.svelte.js';
import { mark, reportError, toasts } from '#lib/overlays.svelte.js';

export const TODAY_FOLDER = 'today.folder';
const NEW_FOLDER = 'daily';
const RECENT = 60;
const DATED = /^(\d{4}-\d{2}-\d{2})( \p{L}+)?$/u;

type Dated = { id: string; source_id: string; rel_path: string; title: string };
export type DailyHome = { source: Source; dir: string; weekday: boolean };

const homeOf = (r: Dated) => folderId(r.source_id, r.rel_path.split('/').slice(0, -1).join('/'));

async function dated(limit?: number): Promise<Dated[]> {
	const rows = await select<Dated>(
		`SELECT id, source_id, rel_path, title FROM documents
		WHERE deleted_at IS NULL AND document_type = 'md'
			AND title GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
		ORDER BY title DESC${limit ? ` LIMIT ${limit}` : ''}`
	);
	return rows.filter((r) => DATED.test(r.title) && !cloudStatus.guest(r.source_id));
}

function busiest(rows: Dated[]): string | null {
	const counts = new Map<string, number>();
	for (const r of rows) counts.set(homeOf(r), (counts.get(homeOf(r)) ?? 0) + 1);
	return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

async function chosen(sources: Source[]): Promise<string | null> {
	const id = appSettings?.get<string>(TODAY_FOLDER);
	if (!id || !sources.some((s) => s.id === folderIdSource(id))) return null;
	if (!folderIdPath(id)) return id;
	return (await Folder.list()).some((f) => f.id === id) ? id : null;
}

const movedWatchers = new Set<() => void>();

export function onDailyMoved(cb: () => void): () => void {
	movedWatchers.add(cb);
	return () => movedWatchers.delete(cb);
}

export async function dailyHome(): Promise<DailyHome | null> {
	const [sources, recent] = await Promise.all([listSources(), dated(RECENT)]);
	const id = (await chosen(sources)) ?? busiest(recent);
	const latest = recent.find((r) => !id || homeOf(r) === id);
	const weekday = !latest || latest.title.includes(' ');
	const source = id ? sources.find((s) => s.id === folderIdSource(id)) : await creationSource();
	return source ? { source, dir: id ? folderIdPath(id) : NEW_FOLDER, weekday } : null;
}

export async function dailyNote(day: Date): Promise<MarkdownHandle | null> {
	const home = await dailyHome();
	if (!home) return null;
	const iso = isoDay(day);
	const here = folderId(home.source.id, home.dir);
	const rows = await select<Dated>(
		`SELECT id, source_id, rel_path, title FROM documents
		WHERE deleted_at IS NULL AND document_type = 'md' AND title GLOB ?1 AND source_id = ?2`,
		[`${iso}*`, home.source.id]
	);
	const found = rows.find((r) => DATED.test(r.title) && homeOf(r) === here);
	if (found) {
		const doc = await Doc.load(found.id);
		return doc instanceof MarkdownHandle ? doc : null;
	}
	const name = home.weekday
		? `${iso} ${day.toLocaleDateString(undefined, { weekday: 'long' })}`
		: iso;
	return MarkdownHandle.draftAt(home.source, `${home.dir ? `${home.dir}/` : ''}${name}.md`);
}

export function homeName(home: DailyHome): string {
	return home.dir.split('/').pop() || sourceName(home.source);
}

export async function useForToday(id: string): Promise<void> {
	try {
		const all = await dated();
		const old = busiest(all.filter((r) => homeOf(r) !== id));
		const left = old ? all.filter((r) => homeOf(r) === old) : [];
		await appSettings?.set(TODAY_FOLDER, id);
		const source = (await listSources()).find((s) => s.id === folderIdSource(id));
		const name = folderIdPath(id).split('/').pop() || (source ? sourceName(source) : '');
		const count = left.length === 1 ? '1 older note' : `${left.length} older notes`;
		toasts.push(`Daily notes now go in ${mark('folder', name)}.`, {
			variant: 'info',
			timeout: left.length ? 12000 : undefined,
			action: left.length
				? {
						label: `Move ${count}`,
						run: () =>
							void moveAllInto(
								id,
								left.map((r) => ({ kind: 'doc' as const, id: r.id }))
							).then(() => movedWatchers.forEach((cb) => cb()))
					}
				: undefined
		});
	} catch (e) {
		reportError(e, "That folder couldn't be set for Today.", () => useForToday(id));
	}
}
