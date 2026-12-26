import { select } from '#lib/services/db.js';
import { SNIPPET_MARK_START, SNIPPET_MARK_END } from '#lib/util/dom.js';

// Ranking constants (fml I spent 4 hours playing with this shiot)
const MAX_RESULTS = 100;
const TITLE_POOL = 200;
const FTS_MIN_CHARS = 5;
const FTS_CANDIDATE_POOL = 25;
const PDF_PAGE_POOL = 100;
const SEARCH_PDF_TEXT = false;
const BM25_SATURATION = 5.0;
const BODY_QUALITY_CAP = 0.9;
const PHRASE_BONUS = 0.15;
const PHRASE_QUALITY_CAP = 0.95;
const EXACT_TITLE_QUALITY = 1.5;
const RECENCY_WEIGHT = 0.5;
const RECENCY_SCALE_DAYS = 7;
const RECENCY_DEFAULT_DAYS = 365;
const CONTAINER_PREFIX_MIN_CHARS = 3;
const CONTAINER_MAX_RESULTS = 5;

// compiled sql filter for tyhe cool and the hip
export interface SearchScope {
	sql: string;
	params: unknown[];
	includeDeleted?: boolean;
}

interface DocRow {
	id: string;
	title: string;
	rel_path: string | null;
	source_id: string | null;
	accessed_at: number | null;
	deleted_at: number | null;
	document_type: string;
}

interface FtsRow extends DocRow {
	snippet: string;
	bm25: number;
	page: number | null;
}

interface FtsTable {
	name: string;
	on: string;
	body: number;
	page: string;
	pool: number;
}

const NOTES: FtsTable = {
	name: 'documents_fts',
	on: 'd.rowid = documents_fts.rowid',
	body: 1,
	page: 'NULL',
	pool: FTS_CANDIDATE_POOL
};

const PDF_PAGES: FtsTable = {
	name: 'pdf_text_fts',
	on: 'd.id = pdf_text_fts.doc_id',
	body: 2,
	page: 'pdf_text_fts.page',
	pool: PDF_PAGE_POOL
};

export async function searchDocuments(query: string, scope?: SearchScope): Promise<SearchResult[]> {
	const q = query.trim();
	if (scope) return q.length === 0 ? recents(scope) : hybrid(query, q, scope);

	const [docs, containers] = await Promise.all([
		q.length === 0 ? recents() : hybrid(query, q),
		containerMatches(q)
	]);
	return [...containers, ...docs];
}

// Documents only, matched on title alone, ranked the same way (the editor's [[ menu)
export async function searchTitles(query: string, scope: SearchScope): Promise<SearchResult[]> {
	const q = query.trim();
	if (q.length === 0) return recents(scope);
	const candidates = titleCandidates(await titleMatches(q, scope), q);
	return rankByRecency([...candidates.values()]).map((c) => c.result);
}

function scoped(scope?: SearchScope): { and: string; params: unknown[] } {
	return scope?.sql
		? { and: ` AND (${scope.sql})`, params: scope.params }
		: { and: '', params: [] };
}

// the global search reveals deleted notes, since a name is what people remember; a scoped one
// (a view, the link menu) sees only what its scope can hold
function liveOnly(scope?: SearchScope): string {
	return !scope || scope.includeDeleted ? '' : ' AND d.deleted_at IS NULL';
}

function namedOnly(scope?: SearchScope): string {
	return scope ? '' : ` AND json_extract(d.properties, '$.views.annotation') IS NULL`;
}

function docResult(row: DocRow): SearchResult {
	return {
		id: row.id,
		title: row.title,
		rel_path: row.rel_path,
		source_id: row.source_id,
		score: 0,
		match_indices: [],
		kind: 'document',
		document_type: row.document_type,
		group_type: null,
		snippet: null,
		deleted: !!row.deleted_at
	};
}

async function recents(scope?: SearchScope): Promise<SearchResult[]> {
	const s = scoped(scope);
	const docs = await select<DocRow>(
		`SELECT id, title, rel_path, source_id, accessed_at, deleted_at, document_type FROM documents d
		 WHERE d.deleted_at IS NULL${namedOnly(scope)}${s.and} ORDER BY accessed_at DESC LIMIT ?`,
		[...s.params, MAX_RESULTS]
	);
	if (scope) return docs.map(docResult);

	const groups = await select<{
		id: string;
		slug: string;
		group_type: string;
		source_id: string | null;
		accessed_at: number;
	}>(
		`SELECT id, slug, 'tag' AS group_type, NULL AS source_id, accessed_at FROM tags
         UNION ALL
         SELECT id, slug, 'folder' AS group_type, source_id, accessed_at FROM folders WHERE parent_id IS NOT NULL
         ORDER BY accessed_at DESC LIMIT ?`,
		[MAX_RESULTS]
	);
	const sources = await select<{ id: string; title: string; accessed_at: number }>(
		'SELECT id, title, accessed_at FROM sources ORDER BY accessed_at DESC LIMIT ?',
		[MAX_RESULTS]
	);

	const merged: { at: number; result: SearchResult }[] = [
		...docs.map((d) => ({ at: d.accessed_at ?? 0, result: docResult(d) })),
		...groups.map((g) => ({
			at: g.accessed_at ?? 0,
			result: container(g.id, g.slug, 'group', 0, g.group_type, g.source_id)
		})),
		...sources.map((v) => ({
			at: v.accessed_at ?? 0,
			result: container(v.id, v.title, 'source', 0)
		}))
	];
	merged.sort((a, b) => b.at - a.at);
	return merged.slice(0, MAX_RESULTS).map((m) => m.result);
}

function lowered(column: string, needle: string): string {
	return [...new Set(needle)]
		.filter((c) => c > '\x7f' && c.toUpperCase() !== c && [...c.toUpperCase()].length === 1)
		.reduce((sql, c) => `replace(${sql}, '${c.toUpperCase()}', '${c}')`, `lower(${column})`);
}

// instr matches first (e.g. q:"lo" => a:"lobster")
async function titleMatches(q: string, scope?: SearchScope): Promise<DocRow[]> {
	const s = scoped(scope);
	const needle = q.toLowerCase();
	const title = lowered('d.title', needle);
	return select<DocRow>(
		`SELECT id, title, rel_path, source_id, accessed_at, deleted_at, document_type FROM documents d
		 WHERE instr(${title}, ?) > 0${liveOnly(scope)}${namedOnly(scope)}${s.and}
		 ORDER BY instr(${title}, ?) ASC, length(d.title) ASC LIMIT ?`,
		[needle, ...s.params, needle, TITLE_POOL]
	);
}

// substring match rank groups
function titleQuality(title: string, query: string): { quality: number; indices: number[] } | null {
	const chars = [...title];
	const lower = chars.map((c) => c.toLowerCase());
	const needle = [...query.toLowerCase()];
	let start = -1;
	outer: for (let i = 0; i + needle.length <= lower.length; i++) {
		for (let j = 0; j < needle.length; j++) {
			if (lower[i + j] !== needle[j]) continue outer;
		}
		start = i;
		break;
	}
	if (start < 0) return null;
	const wordStart = start === 0 || !/[\p{L}\p{N}]/u.test(chars[start - 1]);
	const quality =
		needle.length === chars.length
			? EXACT_TITLE_QUALITY
			: start === 0
				? 0.9
				: wordStart
					? 0.8
					: 0.6;
	return { quality, indices: Array.from({ length: needle.length }, (_, i) => start + i) };
}

function ftsMatchQuery(query: string): string | null {
	const terms = query.split(/\s+/).filter(Boolean);
	if (terms.length === 0) return null;
	const out = terms.map((t) => `"${t.replaceAll('"', '""')}"`).join(' ');
	return /\s$/.test(query) ? out : out + '*';
}

function ftsPhraseQuery(query: string): string | null {
	const terms = query.split(/\s+/).filter(Boolean);
	if (terms.length < 2) return null;
	const out = `"${terms.join(' ').replaceAll('"', '""')}"`;
	return /\s$/.test(query) ? out : out + '*';
}

async function ftsPass(t: FtsTable, match: string | null, scope?: SearchScope): Promise<FtsRow[]> {
	if (!match) return [];
	const s = scoped(scope);
	try {
		return await select<FtsRow>(
			`SELECT d.id, d.title, d.rel_path, d.source_id, d.accessed_at, d.deleted_at, d.document_type,
			        snippet(${t.name}, ${t.body}, ?, ?, '…', 16) AS snippet, bm25(${t.name}) AS bm25,
			        ${t.page} AS page
			 FROM ${t.name} JOIN documents d ON ${t.on}
			 WHERE ${t.name} MATCH ?${liveOnly(scope)}${s.and}
			 ORDER BY bm25(${t.name}) LIMIT ?`,
			[SNIPPET_MARK_START, SNIPPET_MARK_END, match, ...s.params, t.pool]
		);
	} catch {
		return [];
	}
}

// Re-center the raw FTS snippet on its match and collapse whitespace.
function tidySnippet(raw: string): string {
	const start = raw.indexOf(SNIPPET_MARK_START);
	const firstMark = start < 0 ? 0 : start;
	const end = raw.lastIndexOf(SNIPPET_MARK_END);
	const lastMark = end < 0 ? raw.length : end + 1;

	const nlBefore = raw.lastIndexOf('\n', firstMark);
	const begin = nlBefore < 0 ? 0 : nlBefore + 1;
	const nlAfter = raw.indexOf('\n', lastMark);
	const stop = nlAfter < 0 ? raw.length : nlAfter;

	return raw.slice(begin, stop).split(/\s+/).filter(Boolean).join(' ');
}

interface Candidate {
	result: SearchResult;
	quality: number;
	accessedAt: number | null;
}

async function hybrid(
	query: string,
	trimmed: string,
	scope?: SearchScope
): Promise<SearchResult[]> {
	const runFts = trimmed.length >= FTS_MIN_CHARS;
	const fts = async (match: string | null) =>
		runFts
			? (
					await Promise.all([
						ftsPass(NOTES, match, scope),
						SEARCH_PDF_TEXT ? ftsPass(PDF_PAGES, match, scope) : []
					])
				).flat()
			: [];
	const [titleRows, matchRows, phraseRows] = await Promise.all([
		titleMatches(trimmed, scope),
		fts(ftsMatchQuery(query)),
		fts(ftsPhraseQuery(query))
	]);

	const candidates = titleCandidates(titleRows, trimmed);

	const passes: [FtsRow[], number, number][] = [
		[matchRows, 0, BODY_QUALITY_CAP],
		[phraseRows, PHRASE_BONUS, PHRASE_QUALITY_CAP]
	];
	for (const [rows, bonus, cap] of passes) {
		for (const row of rows) {
			const relevance = Math.max(-row.bm25, 0);
			const base = (BODY_QUALITY_CAP * relevance) / (relevance + BM25_SATURATION);
			const existing = candidates.get(row.id);
			if (existing) {
				const quality = Math.min(Math.max(existing.quality, base) + bonus, cap);
				if (quality > existing.quality) {
					existing.quality = quality;
					existing.result.snippet = tidySnippet(row.snippet);
					existing.result.page = row.page;
				}
			} else {
				const result = docResult(row);
				result.snippet = tidySnippet(row.snippet);
				result.page = row.page;
				candidates.set(row.id, {
					result,
					quality: Math.min(base + bonus, cap),
					accessedAt: row.accessed_at
				});
			}
		}
	}

	return rankByRecency([...candidates.values()]).map((c) => {
		if (c.result.snippet) c.result.match_indices = [];
		return c.result;
	});
}

function titleCandidates(rows: DocRow[], trimmed: string): Map<string, Candidate> {
	const candidates = new Map<string, Candidate>();
	for (const row of rows) {
		const m = titleQuality(row.title, trimmed);
		if (!m) continue;
		const result = docResult(row);
		result.match_indices = m.indices;
		candidates.set(row.id, { result, quality: m.quality, accessedAt: row.accessed_at });
	}
	return candidates;
}

function rankByRecency(candidates: Candidate[]): Candidate[] {
	const now = Date.now();
	for (const c of candidates) {
		const days =
			c.accessedAt != null ? Math.max(now - c.accessedAt, 0) / 86_400_000 : RECENCY_DEFAULT_DAYS;
		const boost = c.result.deleted ? 1 : 1 + RECENCY_WEIGHT / (1 + days / RECENCY_SCALE_DAYS);
		c.result.score = c.quality * boost;
	}
	candidates.sort(
		(a, b) => b.result.score - a.result.score || a.result.title.localeCompare(b.result.title)
	);
	return candidates.slice(0, MAX_RESULTS);
}

function container(
	id: string,
	title: string,
	kind: 'group' | 'source',
	matchLen: number,
	groupType: string | null = null,
	sourceId: string | null = null
): SearchResult {
	return {
		id,
		title,
		rel_path: null,
		source_id: sourceId,
		score: 0,
		match_indices: Array.from({ length: matchLen }, (_, i) => i),
		kind,
		group_type: groupType,
		snippet: null
	};
}

async function containerMatches(q: string): Promise<SearchResult[]> {
	if (q.length < CONTAINER_PREFIX_MIN_CHARS) return [];
	const needle = q.toLowerCase();
	const like = needle + '%';
	const slug = lowered('slug', needle);
	const matchLen = [...q].length;
	const [sources, groups] = await Promise.all([
		select<{ id: string; title: string }>(
			`SELECT id, title FROM sources WHERE ${lowered('title', needle)} LIKE ? ORDER BY length(title) ASC, title ASC LIMIT ?`,
			[like, CONTAINER_MAX_RESULTS]
		),
		select<{
			id: string;
			slug: string;
			group_type: string;
			source_id: string | null;
		}>(
			`SELECT id, slug, group_type, source_id FROM (
           SELECT id, slug, 'tag' AS group_type, NULL AS source_id FROM tags WHERE ${slug} LIKE ?1
           UNION ALL
           SELECT id, slug, 'folder' AS group_type, source_id FROM folders WHERE parent_id IS NOT NULL AND ${slug} LIKE ?1
         ) ORDER BY (group_type = 'folder') ASC, length(slug) ASC, slug ASC LIMIT ?2`,
			[like, CONTAINER_MAX_RESULTS]
		)
	]);
	return [
		...sources.map((s) => container(s.id, s.title, 'source', matchLen)),
		...groups.map((g) => container(g.id, g.slug, 'group', matchLen, g.group_type, g.source_id))
	];
}

export interface SearchResult {
	id: string;
	title: string;
	rel_path: string | null;
	source_id: string | null;
	score: number;
	match_indices: number[];
	kind: 'document' | 'group' | 'source' | 'view';
	document_type?: string;
	group_type: string | null;
	snippet?: string | null;
	page?: number | null;
	emoji?: string;
	deleted?: boolean;
}
