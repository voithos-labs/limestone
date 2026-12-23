/**
 * So what is a view? Hmm good question
 *
 * A view is a way to display a group of documents, with specialized views for representing certain
 * kinds of documents in certain ways
 *
 * I think notion does view UI well so I will take some insporation from them there.
 *
 * Okay but what does a group of documents really mean? Well okay: at least one group, with filters.
 *
 * There are a few ways to do this but the simplest and cleanest is probably using the properties
 * object all documents hold
 *
 * Alternatives that came to mind were using nested/global groups (e.g. 'done') which would allow a
 * view, my-view, to be stateful via a members intersection with the group done -- if in group done,
 * mark as done. Marking something done => add to done group.
 *
 * Edge case city baby
 *
 * How do you store a prop like due-date? Pain in the ass, hybrid is overengineered for nothing
 * => use views.<view-slug>.<prop> as flat frontmatter keys, into props object at runtime
 *
 * Orphaned data you say when you move a doc out of a group or delete a view etc.? Yep, harmless
 * (it's scoped!) orphaned data that we can safely clean (easy to check view membership)
 *
 * In MarkdownHandle, it's clear where this lives
 * In an actual .md document file it lives in the frontmatter -- this does mean you can't use
 * certain view features without yaml frontmatter enabled though )-(
 *
 * okay so I'm thinking this is just fine, almost all docs can have frontmatter even in git repos
 * except maybe readme.md and other key files, for which maybe we can set up a pattern or whatever
 * .gitignore style or something -- we already have something similar for indexing ignores
 *
 * okay this works but got to think about view action => document consequence dataflow
 *
 * ---
 *
 * things have been thought about, I've decided to make views match 1:1 with projects, and less
 * complex structures below this, like to do lists. So up to
 *
 * ---
 *
 * for now I'm just going to store the views in a global json, at the install route.
 */

import { v4 as uuidv4 } from 'uuid';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import type { Component } from 'svelte';
import { CircleCheckBig, Highlighter } from '@lucide/svelte';
import { personMatch } from '#lib/views/people.js';
import type MarkdownHandle from '#lib/models/MarkdownHandle.js';
import type Tag from '#lib/models/Tag.js';
import Folder, {
	folderId,
	folderIdPath,
	folderIdSource,
	isSourceRoot
} from '#lib/models/Folder.js';
import {
	getSource,
	listSources,
	onSourceReconciled,
	sourceName,
	type Source
} from '#lib/models/Source.js';
import { execute, select } from '#lib/services/db.js';
import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
import { toasts } from '#lib/overlays.svelte.js';
import { resolveRelativeDate, wallClockToMs } from '#lib/views/dateFormat.js';
import { appSettings, foldersHidden } from '#lib/models/Settings.svelte.js';

export type ViewFaceType =
	| 'list'
	| 'masonry'
	| 'feed'
	| 'dashboard'
	| 'projects'
	| 'doc'
	| 'kanban'
	| 'calendar'
	| 'pinned'
	| 'journal';

interface ViewFaceJSON {
	id: string;
	type: ViewFaceType;
	name?: string;
	display_field_ids: string[];
	additive_filter: FilterCompound;
	sort: SortKey[];
	config: Record<string, any>;
	body?: ViewFaceJSON | null;
}

const FACE_TYPE_LABEL: Record<ViewFaceType, string> = {
	list: 'List',
	masonry: 'Masonry',
	feed: 'Feed',
	dashboard: 'Dashboard',
	projects: 'Overview',
	doc: 'Document',
	kanban: 'Board',
	calendar: 'Calendar',
	pinned: 'Pinned',
	journal: 'Journal'
};

export class ViewFace {
	id: string; // uuid
	type: ViewFaceType;
	name: string = $state('');
	display_field_ids: string[] = $state([]); // ORDERED LIST OF FIELD IDS
	additive_filter: FilterCompound = $state({ op: 'and', children: [] }); // View filters AND this node
	sort: SortKey[] = $state([]);
	config: Record<string, any> = $state({});
	// A compound face (journal) renders another face as its body; the parent owns
	// the body's additive_filter to scope it (e.g. to the selected day). A journal
	// always has one: a face saved before the doc face existed (body: null) meant
	// "show the day's document", which is now a doc body.
	body: ViewFace | null = $state(null);

	constructor(json: ViewFaceJSON) {
		this.id = json.id;
		this.type = json.type;
		this.name = json.type === 'projects' && json.name === 'Projects' ? '' : (json.name ?? '');
		this.display_field_ids = json.display_field_ids;
		this.additive_filter = json.additive_filter;
		this.sort = json.sort;
		this.config = json.config;
		if (!this.sort.length && ((this.config.order as string[] | undefined)?.length ?? 0) > 0)
			this.sort = [{ field_id: MANUAL_SORT, direction: 'asc' }];
		this.body = json.body
			? new ViewFace({ ...json.body, additive_filter: { op: 'and', children: [] } })
			: json.type === 'journal'
				? ViewFace.create('doc')
				: null;
	}

	// a list face drawn as cards reads as a grid
	get isCards(): boolean {
		return this.type === 'list' && this.config.layout === 'grid';
	}

	get label(): string {
		return this.name || (this.isCards ? 'Grid' : FACE_TYPE_LABEL[this.type]);
	}

	static create(
		type: ViewFaceType,
		display_field_ids: string[] = [],
		additive_filter: FilterCompound = { op: 'and', children: [] },
		sort: SortKey[] = [],
		config: Record<string, any> = {}
	): ViewFace {
		return new ViewFace({
			id: uuidv4(),
			type,
			display_field_ids,
			additive_filter,
			sort,
			config
		});
	}

	addBasicFilter(filter: FilterLeaf) {
		this.additive_filter.children.push(filter);
	}

	removeFilter(filter: FilterLeaf) {
		const i = this.additive_filter.children.indexOf(filter);
		if (i >= 0) this.additive_filter.children.splice(i, 1);
	}

	toJSON(): ViewFaceJSON {
		return {
			id: this.id,
			type: this.type,
			name: this.name,
			display_field_ids: this.display_field_ids,
			additive_filter: this.additive_filter,
			sort: this.sort,
			config: this.config,
			body: this.body ? this.body.toJSON() : null
		};
	}
}

// ── Fields ────────────────────────────────────────────────────────────

/**
 * Okay so hmm so
 *
 * Views have really two kinds of fields, and many types of fields
 * The kinds are mapped fields (to an existing attribute of the document), and per doc stateful
 * fields that add a property to every document
 *
 * Mapped: tags, file path, created at, any derivatives of these through a formula / calculation
 * Per doc stateful: due date, done status, priority, etc.
 *
 * Making this work between faces is going to be annoying as balls but whatever
 *
 * Have to think about sorting I suppose too
 *
 */

// built-ins: derived (mapped) from existing document attributes

const BUILTIN_FIELD_TYPES = ['title', 'tags', 'folder', 'created_at', 'updated_at'] as const;

// idk probably some more this seems fine for now
export type ViewFieldType =
	| 'date'
	| 'text'
	| 'number'
	| 'boolean'
	| 'select'
	| 'multiselect' // might prune
	| 'person'
	| (typeof BUILTIN_FIELD_TYPES)[number];

// user-creatable stateful field types (e.g. due-date, etc.)
export const CREATABLE_FIELD_TYPES = [
	'text',
	'number',
	'date',
	'boolean',
	'select',
	'multiselect',
	'person'
] as const;

// does this add a prop to documents? If not it is derived (mapped)
export function isDerived(type: ViewFieldType): boolean {
	return (BUILTIN_FIELD_TYPES as readonly string[]).includes(type);
}

// ── Built-in units ───────────────────────────────────────────────────────────────────

/**
 * Units whose definition comes from code. Their fields are overlaid onto every view at load
 * and never persisted, so changing the registry changes every view at once
 */

export interface BuiltinUnit {
	unit: string;
	icon: Component;
	fields: ViewField[];
	display: string[];
	assigned?: boolean;
}

function builtinField(
	unit: string,
	name: string,
	type: ViewFieldType,
	config: Record<string, any> = {}
): ViewField {
	return { id: `${unit}/${name}`, name, type, config, unit };
}

export function isReadOnlyField(field: Pick<ViewField, 'config'>): boolean {
	return !!field.config?.readonly;
}

export function isAssignedUnit(unitId: string): boolean {
	return !!BUILTIN_UNITS[unitId]?.assigned;
}

export const ANNOTATION = 'tag:annotation';

export const TODO = 'tag:todo';
export const TODO_DONE = `${TODO}/done`;
export const TODO_STATUS = `${TODO}/status`;
export const TODO_ASSIGNED = `${TODO}/assigned`;

// a todo's progression: each option sits on one side of the done checkbox. The list is one
// per app, kept in settings, so every view agrees on the workflow
export type StatusOption = { value: string; color: number; done: boolean };
export const DEFAULT_STATUSES: StatusOption[] = [
	{ value: 'todo', color: 0, done: false },
	{ value: 'doing', color: 4, done: false },
	{ value: 'done', color: 12, done: true }
];

export function isStatusField(field: Pick<ViewField, 'id'>): boolean {
	return field.id === TODO_STATUS;
}

const liveStatuses: StatusOption[] = $state([]);

export function statusOptions(): StatusOption[] {
	return liveStatuses;
}

export function loadStatuses(): void {
	const saved = appSettings?.get<StatusOption[]>('todo.statuses') ?? DEFAULT_STATUSES;
	liveStatuses.splice(0, liveStatuses.length, ...saved.map((o) => ({ ...o })));
}

export function saveStatuses(options: StatusOption[]): void {
	const next = options.map((o) => ({ value: o.value, color: o.color, done: !!o.done }));
	liveStatuses.splice(0, liveStatuses.length, ...next);
	void appSettings?.set(
		'todo.statuses',
		next.map((o) => ({ ...o }))
	);
}

export const BUILTIN_UNITS: Record<string, BuiltinUnit> = {
	[TODO]: {
		unit: TODO,
		icon: CircleCheckBig,
		fields: [
			builtinField(TODO, 'done', 'boolean'),
			builtinField(TODO, 'status', 'select'),
			builtinField(TODO, 'due', 'date'),
			builtinField(TODO, 'scheduled', 'date'),
			builtinField(TODO, 'assigned', 'person')
		],
		display: [`${TODO}/done`, `${TODO}/due`, `${TODO}/scheduled`, TODO_ASSIGNED]
	},
	[ANNOTATION]: {
		unit: ANNOTATION,
		icon: Highlighter,
		assigned: true,
		fields: [
			builtinField(ANNOTATION, 'quote', 'text', { readonly: true }),
			builtinField(ANNOTATION, 'page', 'number', { readonly: true }),
			builtinField(ANNOTATION, 'color', 'select', {
				options: [
					{ value: 'accent', color: 0 },
					{ value: 'amber', color: 4 },
					{ value: 'sage', color: 7 },
					{ value: 'sky', color: 10 },
					{ value: 'rose', color: 15 },
					{ value: 'violet', color: 13 }
				]
			})
		],
		display: [`${ANNOTATION}/quote`, `${ANNOTATION}/color`, `${ANNOTATION}/page`]
	}
};

const BUILTIN_FIELD_IDS = new Set(
	Object.values(BUILTIN_UNITS).flatMap((u) => u.fields.map((f) => f.id))
);

// fresh copies: views hold their fields in $state and write config in place
function builtinFields(): ViewField[] {
	return Object.values(BUILTIN_UNITS).flatMap((u) =>
		u.fields.map((f) => ({
			...f,
			config: isStatusField(f) ? { options: liveStatuses } : { ...f.config }
		}))
	);
}

export function isBuiltinUnit(unitId: string): boolean {
	return unitId in BUILTIN_UNITS;
}

export const DELETED = 'deleted';

export function isBuiltinField(field: Pick<ViewField, 'id'>): boolean {
	return BUILTIN_FIELD_IDS.has(field.id);
}

// derived and registry fields can't be renamed, retyped or removed
export function isLockedField(field: ViewField): boolean {
	return isDerived(field.type) || isBuiltinField(field);
}

export interface ViewField {
	id: string; // uuid
	name: string; // all lowercase, alphanumeric, '-' and '_'
	type: ViewFieldType;
	config: Record<string, any>; // field specific config, e.g. mappings & formulas
	unit?: string; // owning unit; its values live under views.<unitPropKey(unit)>.<name>
	// todo: think about adding 'locked' bool for UX
}

function createViewField(
	name: string,
	type: ViewFieldType,
	config: Record<string, any> = {},
	unit?: string
): ViewField {
	return {
		id: uuidv4(),
		name,
		type,
		config,
		...(unit ? { unit } : {})
	};
}

export function fieldKey(field: ViewField): string {
	if (!field.unit) throw new Error(`Stateful field '${field.name}' has no owning unit`);
	return unitPropKey(field.unit);
}

// ── Filters ──────────────────────────────────────────────────────────────────────────

/**
 * so, filters, scope some may say
 *
 * how does one define what a view contains? It's a subset of the global environment, of course
 * so all views can be defined as a filtered set of such
 *
 * uh
 * thinking a simple filters attribute, with is an array of maybe a Filter interface? Needs to
 * serialize nicely.
 *
 * like
 * [
 * { "filter": "group_membership", "op": "in", "value": ["<group-uuid>"] },
 * { "filter": "group_membership", "op": "not_in", "value": ["group-uuid>"] },
 * ]
 *
 * this is kind of verbose though
 *1
 * probably select some groups and such, then some filters like 'done' 'neq' to 'true'
 * so hmm huhg hmm mm, okay will need some ops and types, kind of seems like it intersects with
 * fields
 *
 * view-field <=> view-filter
 *
 * hmm need and or chaining
 *
 * so do I just do a full predicate tree or something like a match 2-layer tree
 *
 * {
 * 	"match": any,
 * 	clauses: [
 *    { "field": "status", "op": "neq", "value": "done" },
 *    { "field": "due", "op": "before", "value": "today" }
 *    { "group_membership" ... }
 * 	]
 * }
 *
 * something like this for 2-layer if I don't want predicate tree, though I'm starting to lean that
 * way -- this does cover 95%+ use cases but why not just make something that covers everything?
 *
 * so something like
 *
 * {
 *   "and": [
 *     { "field": "groups", "op": "in", "value": [<group-uuid>] },
 *     { "field": "done", "op": "eq", "value": false }
 *     {
 *         "or": [
 *           { "field": "priority", "op": "eq", "value": "high" },
 *           { "field": "due", "op": "before", "value": "today" }
 *         ]
 *       }
 *   ]
 * }
 *
 * I can reasonably parse this to sql, thinking if I want an intermediate form though. I think I do
 * for displaying in the UI, and it also makes updating the SQL parser simpler.
 *
 * So what does that intermediate form look like? Uh
 *
 * so first, { "field": new Field(...)} or { "field": <field-uuid> } ; ui will show the field name
 * ;;;;;;;;; this does not really need an intermediate layer, it can just be interpreted directly
 * by the component as it maps pretty well to the UI
 *
 * ;;;;;;;;;;;;;;; but ;;;;;;;;;;;;;;;;
 * there is a more subtle issue here, what if I want a column in a table to display the tags on each
 * document? It renders similarly to multiselect, but has a definite datasource and removing a tag
 * has a different consequence than a simple view-local multiselect (which I might not really need,
 * considering)
 *
 * so where do these intrinsic fields live? Where are they defined? How do they relate to filters?
 * Well, they don't relate to filters because they're just a display artifact -- the thing they are
 * displaying can of course be used in filters though, the doc metadata
 *
 * probably just going to stuff them all in ViewFieldType & VIEW_FIELD_OPS
 */

export const VIEW_FIELD_OPS: Record<ViewFieldType, string[]> = {
	text: ['eq', 'neq', 'contains', 'not_contains', 'starts_with', 'is_empty', 'is_not_empty'],
	number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'is_empty', 'is_not_empty'],
	date: ['eq', 'neq', 'before', 'on_or_before', 'after', 'on_or_after', 'is_empty', 'is_not_empty'],
	boolean: ['eq'],
	select: ['eq', 'neq', 'any_of', 'is_empty', 'is_not_empty'],
	multiselect: ['contains', 'not_contains', 'has_all', 'is_empty', 'is_not_empty'], // might prune multiselect
	person: ['eq', 'neq', 'is_empty', 'is_not_empty'],
	// BUILT-INS
	title: ['eq', 'neq', 'contains', 'not_contains', 'starts_with', 'is_empty', 'is_not_empty'],
	tags: ['has_any', 'has_all', 'has_none'],
	folder: ['in', 'not_in', 'is', 'contains', 'not_contains', 'starts_with'],
	created_at: ['before', 'on_or_before', 'after', 'on_or_after'],
	updated_at: ['before', 'on_or_before', 'after', 'on_or_after']
};

export type FilterNode = FilterCompound | FilterLeaf;

export interface FilterCompound {
	op: 'and' | 'or';
	children: FilterNode[];
}

export interface FilterLeaf {
	field_id: string;
	op: string;
	value: unknown;
}

// ── Sort ─────────────────────────────────────────────────────────────────────────────

export const VIEW_FIELD_SORTABLE: ReadonlySet<ViewFieldType> = new Set([
	'date',
	'text',
	'number',
	'boolean',
	'select',
	'person',
	'title',
	'folder',
	'created_at',
	'updated_at'
]);

export interface SortKey {
	field_id: string;
	direction: 'asc' | 'desc';
	nulls?: 'first' | 'last';
}

export const MANUAL_SORT = 'manual';

export function isManualSort(face: ViewFace): boolean {
	return face.sort[0]?.field_id === MANUAL_SORT;
}

// ── SQL Compilation ──────────────────────────────────────────────────────────────────

interface CompiledFilter {
	sql: string;
	params: unknown[];
}

const UNSAFE_IDENT = /["'\\]|\p{Cc}/u;

function isValidName(s: string): boolean {
	return s !== '' && !UNSAFE_IDENT.test(s);
}

function pathSeg(s: string, kind: string): string {
	if (!isValidName(s)) throw new Error(`Unsafe ${kind}: ${s}`);
	return s;
}

export function sanitizeName(raw: string): string {
	return raw
		.replace(/["'\\]/g, '')
		.replace(/\p{Cc}/gu, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function propPath(field: ViewField): string {
	return `'$.views."${pathSeg(fieldKey(field), 'unit key')}"."${pathSeg(field.name, 'field name')}"'`;
}

function resolveColumn(field: ViewField): string {
	switch (field.type) {
		case 'title':
			return 'd.title';
		case 'folder':
			return 'd.rel_path';
		case 'created_at':
			return 'd.created_at';
		case 'updated_at':
			return 'd.updated_at';
		case 'tags':
			throw new Error(`tags field has no scalar column; handle separately`);
		default: {
			if (isStatusField(field)) return statusColumn(field);
			const value = `json_extract(d.properties, ${propPath(field)})`;
			if (!field.unit?.startsWith('folder:')) return value;
			return `CASE WHEN ${unitScopeSql(field.unit)} THEN ${value} END`;
		}
	}
}

function statusColumn(field: ViewField): string {
	const raw = `json_extract(d.properties, ${propPath(field)})`;
	const done = `json_extract(d.properties, ${propPath({ ...field, id: TODO_DONE, name: 'done' })})`;
	const side = (isDone: boolean) => {
		const values = liveStatuses.filter((o) => o.done === isDone).map((o) => sqlLit(o.value));
		const first = values[0] ?? sqlLit(isDone ? 'done' : 'todo');
		if (values.length === 0) return first;
		return `CASE WHEN ${raw} IN (${values.join(', ')}) THEN ${raw} ELSE ${first} END`;
	};
	return `CASE WHEN ${done} = 1 THEN ${side(true)} ELSE ${side(false)} END`;
}

function sqlLit(s: string): string {
	return `'${s.replace(/'/g, "''")}'`;
}

function unitScopeSql(unitId: string): string {
	const src = `d.source_id = ${sqlLit(folderIdSource(unitId))}`;
	if (isSourceRoot(unitId)) return src;
	const below = sqlLit(`${unitId}/`);
	return `${src} AND (d.folder_id = ${sqlLit(unitId)} OR substr(d.folder_id, 1, length(${below})) = ${below})`;
}

export function rowInUnit(row: Pick<MemberRow, 'source_id' | 'rel_path'>, unitId: string): boolean {
	if (!unitId.startsWith('folder:')) return true;
	if (row.source_id !== folderIdSource(unitId)) return false;
	const path = folderIdPath(unitId);
	return !path || row.rel_path.startsWith(`${path}/`);
}

/**
 * A unit view is 1:1 with an organization unit; a source is its root folder. The unit id both
 * scopes the view and names the frontmatter namespace its stateful props live under: tags key on
 * their bare slug, folders on their leaf name (root is "/"). A value only counts where the unit
 * encloses the document, so same-named folders elsewhere never bleed into each other
 */
export async function unitDisplayName(unitId: string): Promise<string> {
	if (unitId === DELETED) return 'Deleted';
	if (unitId.startsWith('tag:')) return unitId.slice('tag:'.length);
	const path = folderIdPath(unitId);
	if (path) return path.split('/').pop()!;
	return sourceName(await getSource(folderIdSource(unitId)));
}

export function unitPropKey(unitId: string): string {
	if (unitId.startsWith('tag:')) return unitId.slice('tag:'.length);
	return folderPropKey(folderIdPath(unitId));
}

export function folderPropKey(path: string): string {
	return path ? path.slice(path.lastIndexOf('/') + 1) : '/';
}

export function dirOf(relPath: string): string {
	return relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : '';
}

export async function enclosingProjectKeys(sourceId: string, dir: string): Promise<string[]> {
	const segs = dir.split('/').filter(Boolean);
	const ids = [
		folderId(sourceId, ''),
		...segs.map((_, i) => folderId(sourceId, segs.slice(0, i + 1).join('/')))
	];
	const rows = await select<{ id: string }>(
		`SELECT id FROM folders WHERE view = 1 AND id IN (${ids.map(() => '?').join(', ')})`,
		ids
	);
	return rows.map((r) => folderPropKey(folderIdPath(r.id))).filter(isValidName);
}

export async function leftProjectKeys(
	from: { sourceId: string; dir: string },
	to: { sourceId: string; dir: string }
): Promise<string[]> {
	const was = await enclosingProjectKeys(from.sourceId, from.dir);
	if (from.sourceId !== to.sourceId) return was;
	const now = new Set(await enclosingProjectKeys(to.sourceId, to.dir));
	return was.filter((k) => !now.has(k));
}

export async function docIdsWithKey(
	sourceId: string,
	folderId: string,
	key: string
): Promise<string[]> {
	const path = `$.views."${pathSeg(key, 'unit key')}"`;
	const below = isSourceRoot(folderId) ? folderId : `${folderId}/`;
	const rows = await select<{ id: string }>(
		`SELECT id FROM documents
		 WHERE source_id = ?1 AND deleted_at IS NULL AND json_type(properties, ?2) = 'object'
		   AND (folder_id = ?3 OR substr(folder_id, 1, length(?4)) = ?4)`,
		[sourceId, path, folderId, below]
	);
	return rows.map((r) => r.id);
}

export async function renameViewKey(
	sourceId: string,
	folderId: string,
	oldKey: string,
	newKey: string
): Promise<boolean> {
	if (oldKey === newKey || !isValidName(oldKey) || !isValidName(newKey)) return true;
	const docIds = await docIdsWithKey(sourceId, folderId, oldKey);
	if (docIds.length === 0) return true;
	const result = await invoke<BulkResult>('bulk_rename_view_key', {
		sourceId,
		oldKey,
		newKey,
		docIds
	});
	toastBulkFailures([result]);
	return result.failed === 0 && !result.source_unreachable;
}

export async function removeViewKey(
	sourceId: string,
	key: string,
	docIds: string[]
): Promise<boolean> {
	if (docIds.length === 0) return true;
	const result = await invoke<BulkResult>('bulk_remove_view_key', { sourceId, key, docIds });
	toastBulkFailures([result]);
	return result.failed === 0 && !result.source_unreachable;
}

export type KeptValue = { key: string; field: string; value: unknown; docIds: string[] };

export async function readViewKeys(
	sourceId: string,
	folderId: string,
	keys: string[]
): Promise<KeptValue[]> {
	const kept = new Map<string, KeptValue>();
	for (const key of keys) {
		const ids = new Set(await docIdsWithKey(sourceId, folderId, key));
		if (ids.size === 0) continue;
		const rows = await select<{ id: string; props: string }>(
			`SELECT id, json_extract(properties, ?2) AS props FROM documents
			 WHERE source_id = ?1 AND deleted_at IS NULL AND json_type(properties, ?2) = 'object'`,
			[sourceId, `$.views."${pathSeg(key, 'unit key')}"`]
		);
		for (const row of rows) {
			if (!ids.has(row.id)) continue;
			for (const [field, value] of Object.entries(JSON.parse(row.props))) {
				if (value === null) continue;
				const at = JSON.stringify([key, field, value]);
				const same = kept.get(at);
				if (same) same.docIds.push(row.id);
				else kept.set(at, { key, field, value, docIds: [row.id] });
			}
		}
	}
	return [...kept.values()];
}

export async function readDocKeys(docId: string, keys: string[]): Promise<KeptValue[]> {
	const [row] = await select<{ views: string | null }>(
		`SELECT json_extract(properties, '$.views') AS views FROM documents WHERE id = ?1`,
		[docId]
	);
	const views = JSON.parse(row?.views ?? '{}') as Record<string, Record<string, unknown>>;
	return keys.flatMap((key) =>
		Object.entries(views[key] ?? {})
			.filter(([, value]) => value !== null)
			.map(([field, value]) => ({ key, field, value, docIds: [docId] }) as KeptValue)
	);
}

export async function writeViewKeys(sourceId: string, kept: KeptValue[]): Promise<void> {
	const results: BulkResult[] = [];
	for (const k of kept)
		results.push(
			await invoke<BulkResult>('bulk_set_view_field', {
				sourceId,
				viewSlug: k.key,
				fieldName: k.field,
				value: k.value,
				docIds: k.docIds
			})
		);
	toastBulkFailures(results);
}

export async function seenOptionValues(field: ViewField): Promise<string[]> {
	const path = propPath(field);
	const sql =
		field.type === 'multiselect'
			? `SELECT DISTINCT j.value AS v FROM documents d, json_each(d.properties, ${path}) j
				WHERE d.deleted_at IS NULL AND json_type(d.properties, ${path}) = 'array' AND j.type = 'text'`
			: `SELECT DISTINCT json_extract(d.properties, ${path}) AS v FROM documents d
				WHERE d.deleted_at IS NULL AND json_type(d.properties, ${path}) = 'text'`;
	const rows = await select<{ v: string }>(sql, []);
	return rows.map((r) => r.v).filter((v) => v !== '');
}

function compileUnit(unitId: string): CompiledFilter {
	if (unitId === DELETED) return { sql: '', params: [] };
	return unitId.startsWith('tag:')
		? compileTagsLeaf('has_any', [unitId])
		: compileFolderLeaf('in', unitId);
}

function compileFolderLeaf(op: string, value: unknown): CompiledFilter {
	// text ops match the location as written; membership ops take a folder id, 'is' the folder
	// itself with no descent
	switch (op) {
		case 'is':
			return { sql: `d.folder_id = ?`, params: [value] };
		case 'contains':
			return { sql: `d.rel_path LIKE '%' || ? || '%'`, params: [value] };
		case 'not_contains':
			return { sql: `d.rel_path NOT LIKE '%' || ? || '%'`, params: [value] };
		case 'starts_with':
			return { sql: `d.rel_path LIKE ? || '%'`, params: [value] };
	}
	// a folder id carries its path, so a subtree is an id range. A child extends its parent
	// with '/' (0x2F), whose successor is '0' (0x30); the source root has no separator before
	// its children, so its bound comes from the successor of its trailing ':' (0x3A)
	const id = String(value);
	const inFolder = isSourceRoot(id)
		? {
				sql: `(d.folder_id IS NOT NULL AND d.folder_id >= ? AND d.folder_id < ?)`,
				params: [id, `${id.slice(0, -1)};`]
			}
		: {
				sql: `(d.folder_id IS NOT NULL AND (d.folder_id = ? OR (d.folder_id >= ? AND d.folder_id < ?)))`,
				params: [id, `${id}/`, `${id}0`]
			};
	switch (op) {
		case 'in':
			return inFolder;
		case 'not_in':
			return { sql: `NOT ${inFolder.sql}`, params: inFolder.params };
		default:
			throw new Error(`Unsupported op '${op}' for folder`);
	}
}

function compileTagsLeaf(op: string, value: unknown): CompiledFilter {
	const ids = Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
	if (ids.length === 0) {
		if (op === 'has_any') return { sql: '0', params: [] };
		return { sql: '1', params: [] };
	}
	const placeholders = ids.map(() => '?').join(', ');
	const anyExists = `EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = d.id AND dt.tag_id IN (${placeholders}))`;
	switch (op) {
		case 'has_any':
			return { sql: anyExists, params: [...ids] };
		case 'has_none':
			return { sql: `NOT ${anyExists}`, params: [...ids] };
		case 'has_all':
			return {
				sql: `(SELECT COUNT(DISTINCT dt.tag_id) FROM document_tags dt WHERE dt.document_id = d.id AND dt.tag_id IN (${placeholders})) = ?`,
				params: [...ids, ids.length]
			};
		default:
			throw new Error(`Unsupported op '${op}' for tags`);
	}
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function nextDay(dateOnly: string): string {
	const m = dateOnly.match(DATE_ONLY_RE);
	if (!m) return dateOnly;
	const dt = new Date(+m[1], +m[2] - 1, +m[3]);
	dt.setDate(dt.getDate() + 1);
	const p = (n: number) => String(n).padStart(2, '0');
	return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

// A bare YYYY-MM-DD bound spans the whole day, [start, nextDay)
function compileDateOnlyLeaf(
	field: ViewField,
	op: string,
	dateOnly: string,
	expr: string
): CompiledFilter | null {
	const numeric = field.type === 'created_at' || field.type === 'updated_at';
	const lo = numeric ? wallClockToMs(dateOnly) : dateOnly;
	const hi = numeric ? wallClockToMs(nextDay(dateOnly)) : nextDay(dateOnly);
	if (lo === null || hi === null) return null;
	switch (op) {
		case 'before':
			return { sql: `${expr} < ?`, params: [lo] };
		case 'on_or_before':
			return { sql: `${expr} < ?`, params: [hi] };
		case 'after':
			return { sql: `${expr} >= ?`, params: [hi] };
		case 'on_or_after':
			return { sql: `${expr} >= ?`, params: [lo] };
		case 'eq':
			return { sql: `(${expr} >= ? AND ${expr} < ?)`, params: [lo, hi] };
		case 'neq':
			return { sql: `(${expr} < ? OR ${expr} >= ?)`, params: [lo, hi] };
		default:
			return null;
	}
}

function compilePersonLeaf(op: string, value: unknown, expr: string): CompiledFilter {
	const who = personMatch(value);
	if (!who) return { sql: op === 'neq' ? '1' : '0', params: [] };
	const parts = who.texts.map(() => `lower(${expr}) = ?`);
	const params = [...who.texts];
	if (who.id) {
		parts.push(`substr(${expr}, -length(?)) = ?`);
		params.push(`<${who.id}>`, `<${who.id}>`);
	}
	const match = `(${parts.join(' OR ')})`;
	return op === 'neq'
		? { sql: `(${expr} IS NULL OR NOT ${match})`, params }
		: { sql: match, params };
}

function compileLeafSql(field: ViewField, op: string, value: unknown): CompiledFilter {
	if (field.type === 'folder') return compileFolderLeaf(op, value);
	if (field.type === 'tags') return compileTagsLeaf(op, value);

	const expr = resolveColumn(field);
	if (field.type === 'person' && (op === 'eq' || op === 'neq'))
		return compilePersonLeaf(op, value, expr);

	const dateLike =
		field.type === 'date' || field.type === 'created_at' || field.type === 'updated_at';
	if (dateLike) value = resolveRelativeDate(value) ?? value;
	if (dateLike && typeof value === 'string' && DATE_ONLY_RE.test(value)) {
		const compiled = compileDateOnlyLeaf(field, op, value, expr);
		if (compiled) return compiled;
	}

	if (field.type === 'created_at' || field.type === 'updated_at') {
		value = wallClockToMs(value) ?? value;
	}

	// Booleans: an unset prop (NULL) reads as false
	if (field.type === 'boolean' && op === 'eq') {
		const truthy = value === true || value === 'true';
		return truthy
			? { sql: `${expr} = 1`, params: [] }
			: { sql: `(${expr} IS NULL OR ${expr} = 0)`, params: [] };
	}

	// any of list
	if (op === 'any_of') {
		const vals = (Array.isArray(value) ? value : []).filter((v) => typeof v === 'string');
		if (vals.length === 0) return { sql: '1', params: [] };
		const ph = vals.map(() => '?').join(', ');
		return { sql: `${expr} IN (${ph})`, params: vals };
	}

	// all of list
	if (op === 'has_all') {
		const vals = (Array.isArray(value) ? value : []).filter((v) => typeof v === 'string');
		if (vals.length === 0) return { sql: '1', params: [] };
		const ph = vals.map(() => '?').join(', ');
		return {
			sql: `(SELECT COUNT(DISTINCT value) FROM json_each(${expr}) WHERE value IN (${ph})) = ?`,
			params: [...vals, vals.length]
		};
	}

	// good lord
	switch (op) {
		case 'eq':
			return { sql: `${expr} = ?`, params: [value] };
		case 'neq':
			return { sql: `${expr} <> ?`, params: [value] };
		case 'gt':
			return { sql: `${expr} > ?`, params: [value] };
		case 'gte':
			return { sql: `${expr} >= ?`, params: [value] };
		case 'lt':
			return { sql: `${expr} < ?`, params: [value] };
		case 'lte':
			return { sql: `${expr} <= ?`, params: [value] };
		case 'before':
			return { sql: `${expr} < ?`, params: [value] };
		case 'on_or_before':
			return { sql: `${expr} <= ?`, params: [value] };
		case 'after':
			return { sql: `${expr} > ?`, params: [value] };
		case 'on_or_after':
			return { sql: `${expr} >= ?`, params: [value] };
		case 'starts_with':
			return { sql: `${expr} LIKE ? || '%'`, params: [value] };
		case 'contains':
			if (field.type === 'multiselect') {
				return {
					sql: `EXISTS (SELECT 1 FROM json_each(${expr}) WHERE value = ?)`,
					params: [value]
				};
			}
			return { sql: `${expr} LIKE '%' || ? || '%'`, params: [value] };
		case 'not_contains':
			if (field.type === 'multiselect') {
				return {
					sql: `NOT EXISTS (SELECT 1 FROM json_each(${expr}) WHERE value = ?)`,
					params: [value]
				};
			}
			return { sql: `${expr} NOT LIKE '%' || ? || '%'`, params: [value] };
		case 'is_empty':
			if (field.type === 'text' || field.type === 'title') {
				return { sql: `(${expr} IS NULL OR ${expr} = '')`, params: [] };
			}
			if (field.type === 'multiselect') {
				return { sql: `(${expr} IS NULL OR json_array_length(${expr}) = 0)`, params: [] };
			}
			return { sql: `${expr} IS NULL`, params: [] };
		case 'is_not_empty':
			if (field.type === 'text' || field.type === 'title') {
				return { sql: `(${expr} IS NOT NULL AND ${expr} <> '')`, params: [] };
			}
			if (field.type === 'multiselect') {
				return { sql: `(${expr} IS NOT NULL AND json_array_length(${expr}) > 0)`, params: [] };
			}
			return { sql: `${expr} IS NOT NULL`, params: [] };
		default:
			throw new Error(`Unsupported op '${op}' for type '${field.type}'`);
	}
}

export function opTakesValue(op: string): boolean {
	return !['is_empty', 'is_not_empty'].includes(op);
}

// a pred leaf only constrains results once it has not null val
export function isLeafActive(op: string, value: unknown): boolean {
	if (!opTakesValue(op)) return true;
	if (value === null || value === undefined) return false;
	if (typeof value === 'string') return value !== '';
	if (Array.isArray(value)) return value.length > 0;
	return true;
}

function compileNode(node: FilterNode, fieldsById: Map<string, ViewField>): CompiledFilter {
	if ('children' in node) {
		const compiled = node.children
			.map((c) => compileNode(c, fieldsById))
			.filter((c) => c.sql !== '');
		if (compiled.length === 0) return { sql: '', params: [] };
		const joiner = node.op === 'and' ? ' AND ' : ' OR ';
		return {
			sql: '(' + compiled.map((c) => c.sql).join(joiner) + ')',
			params: compiled.flatMap((c) => c.params)
		};
	}
	if (!isLeafActive(node.op, node.value)) return { sql: '', params: [] };
	const field = fieldsById.get(node.field_id);
	if (!field) throw new Error(`Unknown field_id: ${node.field_id}`);
	return compileLeafSql(field, node.op, node.value);
}

function pruneFieldFromFilter(node: FilterCompound, fieldId: string): void {
	node.children = node.children.filter((c) => 'children' in c || c.field_id !== fieldId);
	for (const child of node.children) {
		if ('children' in child) pruneFieldFromFilter(child, fieldId);
	}
}

function compileFilter(filter: FilterNode | null, fields: ViewField[]): CompiledFilter {
	if (!filter) return { sql: '', params: [] };
	const fieldsById = new Map(fields.map((f) => [f.id, f]));
	return compileNode(filter, fieldsById);
}

export function dateGroupSort(face: ViewFace, fields: ViewField[]): SortKey | null {
	const f = fields.find((x) => x.id === face.config.group_by);
	if (!f || !['date', 'created_at', 'updated_at'].includes(f.type)) return null;
	const set = face.sort.find((k) => k.field_id === f.id)?.direction;
	return {
		field_id: f.id,
		direction: set ?? (f.type === 'date' ? 'asc' : 'desc'),
		nulls: 'last'
	};
}

function compileSort(sort: SortKey[], fields: ViewField[]): string {
	const fieldsById = new Map(fields.map((f) => [f.id, f]));
	const terms: string[] = [];
	for (const key of sort) {
		const field = fieldsById.get(key.field_id);
		if (!field || !VIEW_FIELD_SORTABLE.has(field.type)) continue;
		const expr = resolveColumn(field);
		const dir = key.direction === 'desc' ? 'DESC' : 'ASC';
		const nulls = key.nulls === 'first' ? 'NULLS FIRST' : 'NULLS LAST';
		terms.push(`${expr} ${dir} ${nulls}`);
	}
	return terms.join(', ');
}

// ── View Model ───────────────────────────────────────────────────────────────────────

function memberFilter(
	base: FilterCompound,
	face?: ViewFace,
	scope?: FilterNode | null
): FilterNode {
	const children: FilterNode[] = [base];
	if (face) children.push(face.additive_filter);
	if (scope) children.push(scope);
	return children.length === 1 ? base : { op: 'and', children };
}

export interface MemberRow {
	id: string;
	title: string;
	rel_path: string;
	created_at: number;
	updated_at: number;
	deleted_at: number | null;
	properties: string;
	source_id: string;
	document_type: string;
}

interface ViewJSON {
	id: string;
	slug: string;
	unit?: string | null;
	created_at: Date;
	updated_at: Date;
	fields: ViewField[];
	filter: FilterCompound;
	faces: ViewFaceJSON[];
	state: Record<string, any>;
	temporary?: boolean;
	emoji?: string;
	cover?: string;
	cover_hidden?: boolean;
	pinned?: number;
	accessed_at?: Date;
}

// ── Saved views (one file per view) ──────────────────────────────────────────────────

type ViewHome = { kind: 'folder'; sourceId: string; relDir: string } | { kind: 'app'; id: string };

export function isFolderView(json: Pick<ViewJSON, 'unit'>): boolean {
	return !!json.unit?.startsWith('folder:');
}

function homeOf(json: Pick<ViewJSON, 'id' | 'unit'>): ViewHome {
	if (json.unit && isFolderView(json))
		return { kind: 'folder', sourceId: folderIdSource(json.unit), relDir: folderIdPath(json.unit) };
	return { kind: 'app', id: json.id };
}

const viewFileListeners = new Set<(sourceId: string) => void>();

export function onViewFileChange(listener: (sourceId: string) => void): () => void {
	viewFileListeners.add(listener);
	return () => viewFileListeners.delete(listener);
}

const appViewListeners = new Set<() => void>();

export function onAppViewChange(listener: () => void): () => void {
	appViewListeners.add(listener);
	return () => appViewListeners.delete(listener);
}

async function writeHome(home: ViewHome, json: ViewJSON): Promise<void> {
	if (home.kind === 'folder') {
		const { accessed_at: _a, temporary: _t, ...rest } = json;
		await invoke('view_file_write', {
			sourceId: home.sourceId,
			relDir: home.relDir,
			text: JSON.stringify(rest, null, 2)
		});
		for (const listener of viewFileListeners) listener(home.sourceId);
	} else {
		await invoke('app_view_write', { id: home.id, text: JSON.stringify(json, null, 2) });
		for (const listener of appViewListeners) listener();
	}
}

async function removeHome(home: ViewHome): Promise<void> {
	if (home.kind === 'folder') {
		await invoke('view_file_remove', { sourceId: home.sourceId, relDir: home.relDir });
		for (const listener of viewFileListeners) listener(home.sourceId);
	} else {
		await invoke('app_view_remove', { id: home.id });
		for (const listener of appViewListeners) listener();
	}
}

function parseView(text: string): ViewJSON | null {
	try {
		const json = JSON.parse(text);
		return json && typeof json.id === 'string' && Array.isArray(json.faces) ? json : null;
	} catch {
		return null;
	}
}

async function loadViews(): Promise<Map<string, ViewJSON>> {
	const all = new Map<string, ViewJSON>();
	for (const text of await invoke<string[]>('app_views_read')) {
		const json = parseView(text);
		if (json) all.set(json.id, json);
	}
	const rows = await select<{ id: string; accessed_at: number }>(
		`SELECT id, accessed_at FROM folders WHERE view = 1`
	);
	const found = await Promise.all(
		rows.map(async (row) => {
			const text = await invoke<string | null>('view_file_read', {
				sourceId: folderIdSource(row.id),
				relDir: folderIdPath(row.id)
			}).catch(() => null);
			const json = text ? parseView(text) : null;
			return json && isValidName(folderPropKey(folderIdPath(row.id))) ? { row, json } : null;
		})
	);
	const entries = found.filter((e) => e !== null).sort((a, b) => b.row.id.length - a.row.id.length);

	const dirty = new Set<string>();
	const byId = new Map<string, typeof entries>();
	for (const e of entries) byId.set(e.json.id, [...(byId.get(e.json.id) ?? []), e]);
	for (const group of byId.values()) {
		const keeper = group.find((e) => e.json.unit === e.row.id) ?? group[0];
		for (const e of group) {
			const arrived = !!e.json.unit && folderIdSource(e.json.unit) !== folderIdSource(e.row.id);
			if (e !== keeper || arrived || all.has(e.json.id)) {
				e.json = { ...e.json, id: uuidv4() };
				dirty.add(e.json.id);
			}
		}
	}
	for (const e of entries) all.set(e.json.id, e.json);

	const remapAll = (from: string, to: string) => {
		if (from === to) return;
		for (const [id, json] of all) {
			const next = remapIds(json, from, to, true) as ViewJSON;
			if (JSON.stringify(next) !== JSON.stringify(json)) {
				all.set(id, next);
				dirty.add(id);
			}
		}
	};

	for (const { row, json } of entries) {
		const hint = json.unit;
		const sourceId = folderIdSource(row.id);
		const newPath = folderIdPath(row.id);
		const newKey = folderPropKey(newPath);
		const hintPath = hint ? folderIdPath(hint) : newPath;
		const moved = !!hint && hint !== row.id;
		let ok = true;
		if (hintPath) ok = await renameViewKey(sourceId, row.id, `/${hintPath}/`, newKey);
		if (ok && moved) ok = await renameViewKey(sourceId, row.id, folderPropKey(hintPath), newKey);
		if (ok && moved) {
			const copied = await select<{ id: string }>(`SELECT id FROM folders WHERE id = ?1`, [hint]);
			if (copied.length === 0) remapAll(hint!, row.id);
		}
		const live = all.get(json.id)!;
		const carried = moved && !!hintPath && live.cover?.startsWith(`${hintPath}/`);
		const cover = carried ? newPath + live.cover!.slice(hintPath.length) : live.cover;
		all.set(json.id, {
			...live,
			...(cover ? { cover } : {}),
			unit: row.id,
			accessed_at: new Date(row.accessed_at)
		});
		if (!ok) dirty.delete(json.id);
		else if (moved || !hint) dirty.add(json.id);
	}
	for (const id of dirty) {
		const v = all.get(id);
		if (v) void writeHome(homeOf(v), v);
	}
	return all;
}

let views: Promise<Map<string, ViewJSON>> | null = null;

function getViews(): Promise<Map<string, ViewJSON>> {
	return (views ??= loadViews());
}

const openViews = new Set<WeakRef<View>>();

function refreshOpenViews(lost: (home: ViewHome) => boolean): void {
	views = null;
	for (const ref of openViews) {
		const view = ref.deref();
		if (view) void view.absorb(lost);
		else openViews.delete(ref);
	}
}

onSourceReconciled((sourceId, unreachable) =>
	refreshOpenViews((home) => !unreachable && home.kind === 'folder' && home.sourceId === sourceId)
);

export function appViewsReplaced(): void {
	refreshOpenViews((home) => home.kind === 'app');
}

export type CoverArt = { url: string; x: number; y: number; z: number };

export function parseCover(cover: string) {
	const [ref, q] = cover.split('?');
	const p = new URLSearchParams(q ?? '');
	const num = (k: string, d: number) => {
		const v = parseFloat(p.get(k) ?? '');
		return Number.isFinite(v) ? v : d;
	};
	return {
		ref,
		x: Math.min(100, Math.max(0, num('x', 50))),
		y: Math.min(100, Math.max(0, num('y', 50))),
		z: Math.max(1, num('z', 1))
	};
}

export function buildCover(ref: string, x: number, y: number, z: number): string {
	const parts: string[] = [];
	if (x !== 50) parts.push(`x=${x}`);
	if (y !== 50) parts.push(`y=${y}`);
	if (z !== 1) parts.push(`z=${z}`);
	return parts.length ? `${ref}?${parts.join('&')}` : ref;
}

export async function coverArt(
	unit: string | null | undefined,
	cover: string
): Promise<CoverArt | null> {
	if (!cover) return null;
	const { ref, x, y, z } = parseCover(cover);
	if (!unit?.startsWith('folder:')) return { url: convertFileSrc(ref, 'appasset'), x, y, z };
	const s = await getSource(folderIdSource(unit)).catch(() => null);
	return s ? { url: convertFileSrc(`${s.path}/${ref}`), x, y, z } : null;
}

export async function listSavedViewJSON(): Promise<ViewJSON[]> {
	return [...(await getViews()).values()];
}

/** The nearest project on a folder strictly above this one */
export function enclosingProject(unitId: string, saved: ViewJSON[]): ViewJSON | undefined {
	const path = folderIdPath(unitId);
	if (!unitId.startsWith('folder:') || !path) return undefined;
	const parts = path.split('/');
	for (let i = parts.length - 1; i >= 0; i--) {
		const id = folderId(folderIdSource(unitId), parts.slice(0, i).join('/'));
		const found = saved.find((v) => v.unit === id);
		if (found) return found;
	}
	return undefined;
}

export async function saveViewJSON(json: ViewJSON): Promise<void> {
	const all = await getViews();
	const prev = all.get(json.id);
	const home = homeOf(json);
	if (prev) {
		const old = homeOf(prev);
		if (JSON.stringify(old) !== JSON.stringify(home)) await removeHome(old);
	}
	all.set(json.id, json);
	await writeHome(home, json);
}

export async function deleteSavedView(id: string): Promise<void> {
	const all = await getViews();
	const prev = all.get(id);
	if (!prev) return;
	all.delete(id);
	await removeHome(homeOf(prev));
}

export async function isViewSaved(id: string): Promise<boolean> {
	return (await getViews()).has(id);
}

export function remapIds(v: unknown, oldId: string, newId: string, subpaths = false): unknown {
	if (typeof v === 'string') {
		if (v === oldId) return newId;
		if (subpaths && v.startsWith(oldId + '/')) return newId + v.slice(oldId.length);
		return v;
	}
	if (Array.isArray(v)) return v.map((x) => remapIds(x, oldId, newId, subpaths));
	if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
		return Object.fromEntries(
			Object.entries(v).map(([k, val]) => [k, remapIds(val, oldId, newId, subpaths)])
		);
	}
	return v;
}

export async function remapIdsInSavedViews(
	oldId: string,
	newId: string,
	subpaths = false
): Promise<void> {
	for (const json of await listSavedViewJSON()) {
		const next = remapIds(json, oldId, newId, subpaths) as ViewJSON;
		if (JSON.stringify(next) !== JSON.stringify(json)) await saveViewJSON(next);
	}
}

class View {
	id: string; // uuid
	slug: string = $state(''); // display label; for a unit view it is refreshed from the unit on open
	unit: string | null = $state(null); // tag or folder id when this is a unit view
	createdAt: Date;
	updatedAt: Date = $state(new Date());
	fields: ViewField[] = $state([]);
	filter: FilterCompound = $state({ op: 'and', children: [] });
	faces: ViewFace[] = $state([]);
	state: Record<string, any> = $state({});
	temporary: boolean = $state(false);
	emoji: string = $state(''); // user-set per-view emoji
	cover: string = $state('');
	coverHidden: boolean = $state(false);
	pinned: number = $state(0);
	accessedAt: Date = $state(new Date());
	private pristine = '';
	private base = '';
	private fileBase = '';
	private saving = false;

	constructor(json: ViewJSON) {
		this.id = json.id;
		this.createdAt = new Date(json.created_at);
		this.apply(json);
		this.fileBase = JSON.stringify(json);
		openViews.add(new WeakRef(this));
	}

	private apply(json: ViewJSON): void {
		this.slug = json.slug;
		this.unit = json.unit ?? null;
		this.updatedAt = new Date(json.updated_at);
		this.setOwnFields(
			json.fields.map((f) =>
				this.unit && !isDerived(f.type) && !f.unit ? { ...f, unit: this.unit } : f
			)
		);
		this.filter = json.filter;
		this.faces = json.faces.map((j) => new ViewFace(j));
		this.state = json.state ?? {};
		this.temporary = json.temporary ?? false;
		this.emoji = this.builtin ? '' : (json.emoji ?? '');
		this.cover = this.builtin ? '' : (json.cover ?? '');
		this.coverHidden = json.cover_hidden ?? false;
		this.pinned = Number(json.pinned ?? 0);
		// the store hands dates back as strings; the model always holds Dates
		this.accessedAt = new Date(json.accessed_at ?? json.updated_at);
		// a stateful field with no home has nowhere to read or write; drop it and its uses
		for (const f of this.fields.filter((f) => !isDerived(f.type) && !f.unit))
			this.removeField(f.id);
		this.markPristine();
		this.base = JSON.stringify(this.stored());
	}

	private stored(): ViewJSON {
		const { folder: _folder, ...state } = this.state;
		return { ...this.toJSON(), state };
	}

	async absorb(lost: (home: ViewHome) => boolean = () => false): Promise<void> {
		const file = (await getViews()).get(this.id);
		if (!file) {
			if (lost(homeOf(this)) && !this.temporary && !this.saving) this.temporary = true;
			return;
		}
		const theirs = JSON.parse(JSON.stringify(file));
		const seen = JSON.parse(this.fileBase);
		const base = JSON.parse(this.base);
		const mine = JSON.parse(JSON.stringify(this.stored()));
		const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
		const keys = ['fields', 'filter', 'faces', 'state', 'emoji', 'cover', 'cover_hidden', 'pinned'];
		if (!this.unit) keys.push('slug');
		let changed = false;
		for (const key of keys) {
			if (same(theirs[key], seen[key]) || !same(mine[key], base[key])) continue;
			if (same(mine[key], theirs[key])) continue;
			mine[key] = theirs[key];
			changed = true;
		}
		this.fileBase = JSON.stringify(theirs);
		if (!changed) return;
		const folder = this.state.folder;
		this.apply({ ...mine, temporary: this.temporary, accessed_at: this.accessedAt });
		if (folder !== undefined) this.state.folder = folder;
	}

	get builtin(): boolean {
		return !!this.unit && isBuiltinUnit(this.unit);
	}

	private snapshot(): string {
		return JSON.stringify({
			slug: this.slug,
			fields: this.ownFields,
			filter: this.filter,
			faces: this.faces
		});
	}

	markPristine(): void {
		this.pristine = this.snapshot();
	}

	get isDirty(): boolean {
		return this.snapshot() !== this.pristine;
	}

	revert(): void {
		if (!this.pristine) return;
		const snap = JSON.parse(this.pristine);
		this.slug = snap.slug;
		this.setOwnFields(snap.fields);
		this.filter = snap.filter;
		this.faces = snap.faces.map((j: ViewFaceJSON) => new ViewFace(j));
	}

	static create(slug: string): View {
		const view = new View({
			id: uuidv4(),
			slug,
			created_at: new Date(),
			updated_at: new Date(),
			fields: [],
			filter: {
				op: 'and',
				children: []
			},
			faces: [], // probably want default
			state: {}
		});
		view.initDefaultFields();
		view.initDefaultFaces();
		view.markPristine();
		return view;
	}

	static createForUnit(unitId: string, name: string): View {
		const view = View.create(name);
		view.unit = unitId;
		view.temporary = true;
		const builtin = BUILTIN_UNITS[unitId];
		if (unitId === DELETED) {
			const ids = (['title', 'folder', 'updated_at'] as ViewFieldType[]).map(
				(t) => view.fields.find((f) => f.type === t)!.id
			);
			view.faces = [ViewFace.create('list', ids)];
		} else if (unitId === ANNOTATION) {
			const id = (type: ViewFieldType) => view.fields.find((f) => f.type === type)!.id;
			const [quote, color, page] = builtin.display;
			view.faces = [
				ViewFace.create(
					'list',
					[id('title'), quote, color, id('folder'), page],
					undefined,
					[{ field_id: id('updated_at'), direction: 'desc', nulls: 'last' }],
					{ right: [id('folder'), page] }
				)
			];
		} else if (builtin) {
			const title = view.fields.find((f) => f.type === 'title')!.id;
			const [done, ...rest] = builtin.display;
			const due = rest[0];
			const bySoonest: SortKey[] = due ? [{ field_id: due, direction: 'asc', nulls: 'last' }] : [];
			view.faces = [
				ViewFace.create('list', [done, title, ...rest], undefined, bySoonest, {
					group_by: done,
					right: rest
				}),
				ViewFace.create('kanban', [title, ...rest], undefined, bySoonest, {
					group_by: builtin.fields.find((f) => f.type === 'select')?.id ?? done,
					right: rest
				})
			];
		} else if (unitId.startsWith('folder:')) {
			const title = view.fields.find((f) => f.type === 'title')!.id;
			const face = view.faces[0];
			face.config.right = face.display_field_ids.filter((id) => id !== title);
		}
		view.markPristine();
		return view;
	}

	static createFromUnit(unit: Tag | Folder): View {
		return View.createForUnit(unit.id, unit.slug);
	}

	static createFromSource(source: Source): View {
		return View.createForUnit(folderId(source.id, ''), sourceName(source));
	}

	/** The saved view for this unit if there is one, else a fresh temporary one */
	static async forUnit(unitId: string, name: string): Promise<View> {
		const saved = (await listSavedViewJSON()).find((v) => v.unit === unitId);
		return saved ? new View({ ...saved, slug: name }) : View.createForUnit(unitId, name);
	}

	/** What opening a unit shows: its own view, else the nearest project above it, narrowed to it */
	static async forPlace(unitId: string, name: string): Promise<View> {
		const saved = await listSavedViewJSON();
		const own = saved.some((v) => v.unit === unitId);
		const parent = own || foldersHidden() ? undefined : enclosingProject(unitId, saved);
		if (!parent) return View.forUnit(unitId, name);
		const view = new View(parent);
		view.state.folder = unitId;
		return view;
	}

	private initDefaultFields(): void {
		this.fields = [...BUILTIN_FIELD_TYPES.map((t) => createViewField(t, t)), ...builtinFields()];
	}

	// fields this view defines, i.e. everything but the registry overlay
	get ownFields(): ViewField[] {
		return this.fields.filter((f) => !isBuiltinField(f));
	}

	// the id field is gone: a uuid is nothing to display or filter by hand, so saved views lose it
	setOwnFields(fields: ViewField[]): void {
		this.fields = [
			...fields.filter((f) => !isBuiltinField(f) && (f.type as string) !== 'id'),
			...builtinFields()
		];
	}

	private initDefaultFaces(): void {
		this.faces = [ViewFace.create('list', this.defaultFaceFieldIds())];
	}

	private defaultFaceFieldIds(): string[] {
		const wanted: ViewFieldType[] = ['title', 'folder', 'tags', 'updated_at'];
		return wanted
			.map((t) => this.fields.find((f) => f.type === t)?.id)
			.filter((id): id is string => !!id);
	}

	// add a fresh face with the default columns, return it
	addFace(type: ViewFaceType = 'list'): ViewFace {
		const face = ViewFace.create(type, this.defaultFaceFieldIds());
		this.faces = [...this.faces, face];
		return face;
	}

	// swap a compound face's body
	setFaceBody(face: ViewFace, type: ViewFaceType): void {
		face.body = ViewFace.create(type, this.defaultFaceFieldIds());
	}

	// copy an existing face (columns, filters, sort, config) under a new id
	duplicateFace(id: string): ViewFace | undefined {
		const src = this.faces.find((f) => f.id === id);
		if (!src) return undefined;
		const json = src.toJSON();
		const face = new ViewFace({
			...json,
			id: uuidv4(),
			name: src.name ? `${src.name} copy` : '',
			display_field_ids: [...json.display_field_ids],
			sort: [...json.sort],
			additive_filter: JSON.parse(JSON.stringify(json.additive_filter)),
			config: JSON.parse(JSON.stringify(json.config)),
			// regen ids for dupe
			body: json.body ? { ...JSON.parse(JSON.stringify(json.body)), id: uuidv4() } : null
		});
		this.faces = [...this.faces, face];
		return face;
	}

	removeFace(id: string): void {
		if (this.faces.length <= 1) return;
		this.faces = this.faces.filter((f) => f.id !== id);
	}

	addField(field: ViewField) {
		this.fields.push(field);
	}

	removeField(fieldId: string) {
		if (isBuiltinField({ id: fieldId })) return;
		this.fields = this.fields.filter((f) => f.id !== fieldId);
		pruneFieldFromFilter(this.filter, fieldId);
		for (const face of this.faces) {
			for (const f of [face, face.body]) {
				if (!f) continue;
				f.display_field_ids = f.display_field_ids.filter((id) => id !== fieldId);
				pruneFieldFromFilter(f.additive_filter, fieldId);
				f.sort = f.sort.filter((k) => k.field_id !== fieldId);
				if (f.config.group_by === fieldId) delete f.config.group_by;
				// A journal keyed on a deleted date field would lose its day scope entirely
				if (f.config.date_field === fieldId) delete f.config.date_field;
				if (f.config.column_widths) delete f.config.column_widths[fieldId];
			}
		}
	}

	/**
	 * Create a new field of the given type with a unique default name, append it
	 * to the view's fields, and return it. Caller decides display placement.
	 */
	addFieldOfType(type: ViewFieldType): ViewField {
		if (!this.unit) throw new Error('Only unit views can own stateful fields');
		const taken = new Set(this.fields.map((f) => f.name));
		let name: string = type;
		let n = 2;
		while (taken.has(name)) name = `${type}_${n++}`;
		const field = createViewField(name, type, {}, this.unit);
		this.fields.push(field);
		return field;
	}

	/**
	 * Adds a simple filter to the outer 'and' compound predicate
	 */
	addBasicFilter(filter: FilterLeaf) {
		this.filter.children.push(filter);
	}

	/**
	 * Two views can't share a unit, so a copy gives up the unit and keeps its members as an ordinary
	 * filter instead. Stateful fields stay with the unit
	 */
	detachUnit(): void {
		const unitId = this.unit;
		if (!unitId) return;
		for (const f of this.ownFields.filter((f) => !isDerived(f.type))) this.removeField(f.id);
		this.addPlaceFilter(unitId);
		this.unit = null;
	}

	addPlaceFilter(placeId: string): void {
		const isTag = placeId.startsWith('tag:');
		const type: ViewFieldType = isTag ? 'tags' : 'folder';
		let field = this.fields.find((f) => f.type === type);
		if (!field) {
			field = createViewField(type, type);
			this.fields.push(field);
		}
		this.addBasicFilter({
			field_id: field.id,
			op: isTag ? 'has_any' : 'in',
			value: isTag ? [placeId] : placeId
		});
	}

	/** Persist this view to its file and mark it as a saved (non-temporary) view. */
	async save() {
		this.temporary = false;
		this.saving = true;
		try {
			await this.absorb();
			const json = this.stored();
			await saveViewJSON(json);
			this.base = JSON.stringify(json);
			this.fileBase = this.base;
		} finally {
			this.saving = false;
		}
	}

	// a folder view's file is the user's; its access time lives on the folder row instead
	async touchAccessed() {
		if (this.temporary) return;
		this.accessedAt = new Date();
		if (this.unit && isFolderView(this)) {
			await execute(`UPDATE folders SET accessed_at = ?2 WHERE id = ?1`, [
				this.unit,
				this.accessedAt.getTime()
			]);
			const cached = (await getViews()).get(this.id);
			if (cached) cached.accessed_at = this.accessedAt;
		} else {
			await saveViewJSON(this.toJSON());
		}
	}

	/** Remove this view's file; it becomes a temporary view again. */
	async unsave() {
		this.temporary = true;
		await deleteSavedView(this.id);
	}

	static async patch(
		id: string,
		change: Partial<Pick<View, 'pinned' | 'cover' | 'coverHidden'>>
	): Promise<void> {
		const json = (await getViews()).get(id);
		if (!json) return;
		const view = new View(json);
		Object.assign(view, change);
		await view.save();
	}

	static async listSaved(): Promise<View[]> {
		return (await listSavedViewJSON()).map((j) => new View(j));
	}

	toJSON(): ViewJSON {
		return {
			id: this.id,
			slug: this.slug,
			unit: this.unit,
			created_at: this.createdAt,
			updated_at: this.updatedAt,
			fields: this.ownFields,
			filter: this.filter,
			faces: this.faces.map((f) => f.toJSON()),
			state: this.state,
			temporary: this.temporary,
			emoji: this.emoji,
			cover: this.cover,
			cover_hidden: this.coverHidden || undefined,
			pinned: this.pinned || undefined,
			accessed_at: this.accessedAt
		};
	}

	// `scope` is an extra, non-persisted predicate from whoever is rendering the face
	// (a journal scoping its body to the selected day)
	// The unit scope is implicit and always applies; view and face filters are additive on top
	get subfolder(): string | null {
		const sub = this.state.folder as string | undefined;
		const unit = this.unit;
		if (!sub || !unit?.startsWith('folder:') || sub === unit || foldersHidden()) return null;
		if (folderIdSource(sub) !== folderIdSource(unit)) return null;
		const base = folderIdPath(unit);
		return folderIdPath(sub).startsWith(base ? `${base}/` : '') ? sub : null;
	}

	private compileScope(opts?: { face?: ViewFace; scope?: FilterNode | null }): CompiledFilter {
		const compiled = compileFilter(memberFilter(this.filter, opts?.face, opts?.scope), this.fields);
		if (!this.unit) return compiled;
		const unit = compileUnit(this.subfolder ?? this.unit);
		if (!unit.sql) return compiled;
		if (!compiled.sql) return unit;
		return {
			sql: `(${unit.sql} AND ${compiled.sql})`,
			params: [...unit.params, ...compiled.params]
		};
	}

	async getMembers(opts?: {
		face?: ViewFace;
		scope?: FilterNode | null;
		limit?: number;
		offset?: number;
		ids_in?: string[];
	}): Promise<MemberRow[]> {
		const compiled = this.compileScope(opts);
		const params = [...compiled.params];

		const idsIn = opts?.ids_in;
		let idsClause = '';
		if (idsIn !== undefined) {
			if (idsIn.length === 0) return [];
			idsClause = ` AND d.id IN (${idsIn.map(() => '?').join(', ')})`;
			params.push(...idsIn);
		}

		const lead = opts?.face && dateGroupSort(opts.face, this.fields);
		const rest = opts?.face?.sort ?? [];
		const sort = lead ? [lead, ...rest.filter((k) => k.field_id !== lead.field_id)] : rest;
		const orderBy = sort.length ? compileSort(sort, this.fields) : '';

		let sql = `SELECT d.id, d.title, d.rel_path, d.created_at, d.updated_at, d.deleted_at, d.properties, d.source_id,
				d.document_type
			FROM documents d
			WHERE ${this.liveClause()}${compiled.sql ? ` AND ${compiled.sql}` : ''}${idsClause}`;

		if (!idsIn) {
			const latest = this.unit === DELETED ? 'd.deleted_at DESC' : 'd.updated_at DESC';
			sql += ` ORDER BY ${orderBy || latest}`;
		}

		if (opts?.limit !== undefined) {
			sql += ' LIMIT ?';
			params.push(opts.limit);
		}
		if (opts?.offset !== undefined) {
			sql += ' OFFSET ?';
			params.push(opts.offset);
		}

		return select<MemberRow>(sql, params);
	}

	// the Deleted view is the one place deleted rows are members; everywhere else they are not
	private liveClause(): string {
		return this.unit === DELETED ? 'd.deleted_at IS NOT NULL' : 'd.deleted_at IS NULL';
	}

	// This face's scope (view filter + face filter + any extra scope) as compiled SQL
	searchScope(opts?: { face?: ViewFace; scope?: FilterNode | null }): {
		sql: string;
		params: unknown[];
		includeDeleted?: boolean;
	} {
		const compiled = this.compileScope(opts);
		return {
			sql: compiled.sql,
			params: [...compiled.params],
			includeDeleted: this.unit === DELETED
		};
	}

	// the field a face's quick filter bar offers, if it set one that still exists
	quickFilterField(face: ViewFace | undefined): ViewField | null {
		const id = face?.config.quick_filter as string | undefined;
		return id ? (this.fields.find((f) => f.id === id) ?? null) : null;
	}

	// how many members carry each value of a field, within this scope
	async countValues(
		field: ViewField,
		opts?: { face?: ViewFace; scope?: FilterNode | null }
	): Promise<{ value: string; label: string; n: number }[]> {
		const compiled = this.compileScope(opts);
		const where = `${this.liveClause()}${compiled.sql ? ` AND ${compiled.sql}` : ''}`;
		const params = [...compiled.params];
		if (field.type === 'tags') {
			const rows = await select<{ value: string; label: string; n: number }>(
				`SELECT t.id AS value, t.slug AS label, COUNT(*) AS n
				 FROM document_tags dt
				 JOIN tags t ON t.id = dt.tag_id
				 JOIN documents d ON d.id = dt.document_id
				 WHERE ${where}
				 GROUP BY t.id`,
				params
			);
			return rows;
		}
		const rows = await select<{ value: unknown; n: number }>(
			`SELECT ${resolveColumn(field)} AS value, COUNT(*) AS n
			 FROM documents d
			 WHERE ${where} AND ${resolveColumn(field)} IS NOT NULL
			 GROUP BY 1`,
			params
		);
		return rows.map((r) => ({ value: String(r.value), label: String(r.value), n: r.n }));
	}

	// total matching members
	async countMembers(opts?: { face?: ViewFace; scope?: FilterNode | null }): Promise<number> {
		const compiled = this.compileScope(opts);
		const sql = `SELECT COUNT(*) AS n
			FROM documents d
			WHERE ${this.liveClause()}${compiled.sql ? ` AND ${compiled.sql}` : ''}`;
		const [row] = await select<{ n: number }>(sql, [...compiled.params]);
		return row?.n ?? 0;
	}

	// ── Brain Damaging Ops (multi-doc) ──────────────────────────────────────────────────

	renameSlug(newSlug: string): void {
		if (this.unit || !isValidName(newSlug)) return;
		this.slug = newSlug;
	}

	// after the unit itself was renamed on disk: point this open view at the new id so its next
	// autosave doesn't write the old one back over the remapped store
	retarget(oldId: string, newId: string, subpaths = false): void {
		const r = (v: unknown) => remapIds(v, oldId, newId, subpaths);
		this.unit = r(this.unit) as string | null;
		this.fields = this.fields.map((f) => (f.unit ? { ...f, unit: r(f.unit) as string } : f));
		this.filter = r(this.filter) as FilterCompound;
		for (const f of this.faces) f.additive_filter = r(f.additive_filter) as FilterCompound;
		this.state = r(this.state) as Record<string, any>;
	}

	/** Rename a stateful field, moving its stored values to the new key, then update the model */
	async renameField(field: ViewField, newName: string): Promise<void> {
		const oldName = field.name;
		if (isBuiltinField(field) || !isValidName(newName) || newName === oldName) return;
		this.fields = this.fields.map((f) => (f.id === field.id ? { ...f, name: newName } : f));
		await bulkPerSource('bulk_rename_view_field', { viewSlug: fieldKey(field), oldName, newName });
	}

	/** Rename a select/multiselect option value across all stored documents */
	async renameOption(field: ViewField, oldValue: string, newValue: string): Promise<void> {
		if (isBuiltinField(field) && !isStatusField(field)) return;
		await bulkPerSource('bulk_rename_view_option', {
			viewSlug: fieldKey(field),
			fieldName: field.name,
			oldValue,
			newValue
		});
	}

	/** Write a stateful field value onto the given documents in a source */
	async writeFieldValue(
		sourceId: string,
		field: ViewField,
		value: unknown,
		docIds: string[]
	): Promise<BulkResult> {
		return await invoke<BulkResult>('bulk_set_view_field', {
			sourceId,
			viewSlug: fieldKey(field),
			fieldName: field.name,
			value,
			docIds
		});
	}
}

export interface BulkFailure {
	rel_path: string;
	kind: string;
}

export interface BulkResult {
	touched: number;
	failed: number;
	failures: BulkFailure[];
	source_unreachable: boolean;
}

export function describeBulkFailure(r: BulkResult): string {
	if (r.source_unreachable) {
		return "Couldn't save changes: the source folder is unavailable. Check that the drive or folder is connected.";
	}
	const n = r.failed;
	const noun: 'notes' | 'note' = n === 1 ? 'note' : 'notes';
	switch (r.failures[0]?.kind) {
		case 'permission':
			return `${n} ${noun} couldn't be saved: they're read-only or you don't have permission.`;
		case 'not_found':
			return `${n} ${noun} couldn't be found: they may have moved, been deleted, or not yet downloaded from your sync app.`;
		case 'no_space':
			return "Couldn't save changes: your disk is out of space.";
		case 'invalid_data':
			return `${n} ${noun} couldn't be read: their content couldn't be parsed.`;
		case 'locked':
			return `${n} ${noun} are in use by another app. Close them and retry.`;
		default:
			return `${n} ${noun} couldn't be saved.`;
	}
}

export async function bulkPerSource(
	cmd: string,
	args: Record<string, unknown>,
	opts: { silent?: boolean; own?: boolean } = {}
): Promise<{ source: Source; result: BulkResult }[]> {
	const sources = (await listSources()).filter((s) => !opts.own || !cloudStatus.guest(s.id));
	const results: { source: Source; result: BulkResult }[] = [];
	for (const s of sources) {
		results.push({ source: s, result: await invoke<BulkResult>(cmd, { sourceId: s.id, ...args }) });
	}
	if (!opts.silent) toastBulkFailures(results.map((r) => r.result));
	return results;
}

export function toastBulkFailures(results: BulkResult[]): void {
	const failed = results.reduce((n, r) => n + r.failed, 0);
	const source_unreachable = results.some((r) => r.source_unreachable);
	if (failed === 0 && !source_unreachable) return;
	toasts.push(
		describeBulkFailure({
			touched: results.reduce((n, r) => n + r.touched, 0),
			failed,
			failures: results.flatMap((r) => r.failures),
			source_unreachable
		})
	);
}

export default View;
