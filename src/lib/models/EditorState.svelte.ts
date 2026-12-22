/**
 * todo:
 * - [x] Tab interface would be a nice wrapper so we can put more things in tabs
 * >> this would also allow mapping to components
 *
 * okay just thinking: you open the app and your editor state is restored from your last session,
 * do we just store document_ids in the state json?
 *
 * pros: simple, external-edit simple resolve on launch anyways
 * cons: if your document was deleted by an external edit, how are we showing a stub? Db will
 * have data so fine
 *
 * Okay just ids, but then we need two step construction because async eyawheywam fine
 *
 * ---
 *
 * for the accessed order hmm huh hmm just indexes? Then it needs to change on every opening and
 * closing of a tab, which I suppose it would anyway but that is slightly annoying
 * Index makes sense, which means on opening and closing this.docs (push & pop) we need to ensure
 * the accessed order stays synced... or we could calculate the accessed order on each use,
 * trimming it of missing docs lazily, which may have a better saftey net but only works for ids
 *
 * So maybe a set because all ts sets are OrderedSets? ehhh just use ids
 *
 * ---
 * note: technically `EditorState.activeDocumentId` and `EditorState.docsAccessedOrderById` are not exclusive
 *
 * ---
 *
 * okay just thinking about the tab type / class etc. idea and how it can be multiple purpose,
 * i.e. holds tab type, including static?, tab state (scroll pos, cursor pos, zoom, etc.), and serve
 * the basic purpose of interfacing somewhat coherently with the UI. See above todo ^
 *
 * so hm I'm just gonna OOP this bitch java be praised
 *
 */

import { v4 as uuidv4 } from 'uuid';
import MarkdownHandle from '#lib/models/MarkdownHandle.js';
import PdfHandle from '#lib/models/PdfHandle.js';
import type { AnyDoc } from '#lib/models/Doc.js';
import View, { listSavedViewJSON, unitDisplayName } from '#lib/models/View.svelte.js';
import type Session from '#lib/models/Session.svelte.js';

// ── Focus (used elsewhere) ───────────────────────────────────────────────────────────

export type FocusTarget =
	| { kind: 'tab'; id: string }
	| { kind: 'settings' }
	| { kind: 'account' }
	| { kind: 'sources' }
	| { kind: 'search' };

// ── Tabs ─────────────────────────────────────────────────────────────────────────────

export type TabContent =
	| { type: 'markdown'; handle: MarkdownHandle }
	| { type: 'pdf'; handle: PdfHandle }
	| { type: 'view'; view: View }
	| { type: 'new'; id: string }
	| { type: 'home'; id: string }
	| { type: 'shared'; id: string }
	| { type: 'projects'; id: string }
	| { type: 'licenses'; id: string };

// a tab's back stack travels with it, as the same shapes the tab itself serializes
export type TabJSON = TabJSONBase & {
	history?: TabJSONBase[];
	forward?: TabJSONBase[];
	tab_id?: string;
	place?: string;
	detail?: string;
};

type Visit = { content: TabContent; state: Record<string, any> };

type TabJSONBase =
	| { type: 'markdown'; handleId: string; state: Record<string, any>; pinned?: boolean }
	| { type: 'pdf'; handleId: string; state: Record<string, any>; pinned?: boolean }
	| { type: 'view'; view: ReturnType<View['toJSON']>; state: Record<string, any>; pinned?: boolean }
	| { type: 'view-ref'; viewId: string; state: Record<string, any>; pinned?: boolean }
	| { type: 'new'; id: string; state: Record<string, any>; pinned?: boolean }
	| { type: 'home'; id: string; state: Record<string, any>; pinned?: boolean }
	| { type: 'shared'; id: string; state: Record<string, any>; pinned?: boolean }
	| { type: 'projects'; id: string; state: Record<string, any>; pinned?: boolean }
	| { type: 'licenses'; id: string; state: Record<string, any>; pinned?: boolean };
// 'view' inlines the full JSON

export class TabState {
	readonly id: string;
	content: TabContent = $state() as TabContent;
	state: Record<string, any> = $state({});
	pinned: boolean = $state(false);
	place: string | null = $state(null);
	// places this tab showed before the current one, most recent last; travels in state.json
	history: Visit[] = $state([]);
	forward: Visit[] = $state([]);
	detail: string | null = $state(null);
	pageNav?: { back: () => boolean; forward: () => boolean };

	constructor(
		content: TabContent,
		state: Record<string, any> = {},
		pinned = false,
		id = TabState.idOf(content)
	) {
		this.id = id;
		this.content = content;
		this.state = state;
		this.pinned = pinned;
	}

	get type(): TabContent['type'] {
		return this.content.type;
	}

	static idOf(content: TabContent): string {
		switch (content.type) {
			case 'markdown':
			case 'pdf':
				return content.handle.id;
			case 'view':
				return content.view.id;
			case 'new':
			case 'home':
			case 'shared':
			case 'projects':
			case 'licenses':
				return content.id;
		}
	}

	static placeOf(content: TabContent): string | null {
		if (content.type === 'home' || content.type === 'shared' || content.type === 'projects')
			return content.id;
		if (content.type !== 'view' || content.view.temporary || content.view.builtin) return null;
		return content.view.id;
	}

	get origin(): TabContent {
		const first = this.place ?? this.id;
		if (TabState.idOf(this.content) === first) return this.content;
		return this.history.find((h) => TabState.idOf(h.content) === first)?.content ?? this.content;
	}

	get title(): string {
		return this.detail ?? TabState.titleOf(this.origin);
	}

	static titleOf(content: TabContent): string {
		switch (content.type) {
			case 'markdown':
			case 'pdf':
				return content.handle.title;
			case 'view':
				return content.view.slug;
			case 'new':
				return 'New project';
			case 'home':
				return 'Home';
			case 'shared':
				return 'Shared';
			case 'projects':
				return 'Projects';
			case 'licenses':
				return 'Licenses';
		}
	}

	get back(): Visit | undefined {
		return this.history[this.history.length - 1];
	}

	get next(): Visit | undefined {
		return this.forward[this.forward.length - 1];
	}

	// dep
	get handle(): MarkdownHandle | undefined {
		return this.content.type === 'markdown' ? this.content.handle : undefined;
	}

	toJSON(): TabJSON {
		return {
			...TabState.contentToJSON(this.content, this.state, this.pinned),
			tab_id: this.id,
			place: this.place ?? undefined,
			detail: this.detail ?? undefined,
			history: this.history.map((h) => TabState.contentToJSON(h.content, h.state, false)),
			forward: this.forward.map((h) => TabState.contentToJSON(h.content, h.state, false))
		};
	}

	private static contentToJSON(
		content: TabContent,
		state: Record<string, any>,
		pinned: boolean
	): TabJSONBase {
		if (content.type === 'markdown' || content.type === 'pdf') {
			return { type: content.type, handleId: content.handle.id, state, pinned };
		}
		if (
			content.type === 'new' ||
			content.type === 'home' ||
			content.type === 'shared' ||
			content.type === 'projects' ||
			content.type === 'licenses'
		) {
			return { type: content.type, id: content.id, state, pinned };
		}
		if (!content.view.temporary) {
			return { type: 'view-ref', viewId: content.view.id, state, pinned };
		}
		return { type: 'view', view: content.view.toJSON(), state, pinned };
	}

	static docContent(doc: AnyDoc): TabContent {
		return doc instanceof PdfHandle
			? { type: 'pdf', handle: doc }
			: { type: 'markdown', handle: doc };
	}

	static forDoc(doc: AnyDoc): TabState {
		const content = TabState.docContent(doc);
		return new TabState(content, TabState.recall(content));
	}

	static remembered: Record<string, Record<string, any>> = {};
	private static readonly MAX_REMEMBERED = 200;

	static recall(content: TabContent): Record<string, any> {
		if (content.type !== 'pdf') return {};
		const { tool: _tool, ...kept } = $state.snapshot(TabState.remembered[content.handle.id] ?? {});
		return kept;
	}

	static remember(content: TabContent, state: Record<string, any>) {
		if (content.type !== 'pdf') return;
		const all = TabState.remembered;
		delete all[content.handle.id];
		all[content.handle.id] = state;
		const ids = Object.keys(all);
		if (ids.length > TabState.MAX_REMEMBERED) delete all[ids[0]];
	}

	static forView(view: View): TabState {
		return new TabState({ type: 'view', view });
	}

	static forNew(): TabState {
		return new TabState({ type: 'new', id: uuidv4() });
	}

	static forHome(): TabState {
		return new TabState({ type: 'home', id: 'home' });
	}

	static forShared(): TabState {
		return new TabState({ type: 'shared', id: 'shared' });
	}

	static forProjects(): TabState {
		return new TabState({ type: 'projects', id: 'projects' });
	}

	static forLicenses(): TabState {
		return new TabState({ type: 'licenses', id: 'licenses' });
	}

	private static readonly MAX_HISTORY = 10;

	static async loadFromJSON(json: TabJSON): Promise<TabState> {
		const loaded = await TabState.contentFromJSON(json);
		const tab = json.tab_id
			? new TabState(loaded.content, loaded.state, loaded.pinned, json.tab_id)
			: loaded;
		tab.detail = json.detail ?? null;
		tab.place = json.place ?? null;
		tab.history = await TabState.visitsFromJSON(json.history);
		tab.forward = await TabState.visitsFromJSON(json.forward);
		return tab;
	}

	private static async visitsFromJSON(entries: TabJSONBase[] = []): Promise<Visit[]> {
		const visits: Visit[] = [];
		// a document deleted since the last run simply drops out of the stack
		for (const entry of entries.slice(-TabState.MAX_HISTORY)) {
			try {
				const past = await TabState.contentFromJSON(entry);
				visits.push({ content: past.content, state: past.state });
			} catch {
				/* gone */
			}
		}
		return visits;
	}

	private static async contentFromJSON(json: TabJSONBase): Promise<TabState> {
		if (json.type === 'markdown') {
			const handle = await MarkdownHandle.fromID(json.handleId);
			return new TabState({ type: 'markdown', handle }, json.state ?? {}, json.pinned ?? false);
		}
		if (json.type === 'pdf') {
			const handle = await PdfHandle.fromID(json.handleId);
			return new TabState({ type: 'pdf', handle }, json.state ?? {}, json.pinned ?? false);
		}
		if (json.type === 'view' || json.type === 'view-ref') {
			const saved =
				json.type === 'view'
					? json.view
					: (await listSavedViewJSON()).find((v) => v.id === json.viewId);
			if (!saved) throw new Error('Saved view not found');
			const slug = saved.unit
				? await unitDisplayName(saved.unit).catch(() => saved.slug)
				: saved.slug;
			const view = new View({ ...saved, slug });
			return new TabState({ type: 'view', view }, json.state ?? {}, json.pinned ?? false);
		}
		if (
			json.type === 'new' ||
			json.type === 'home' ||
			json.type === 'shared' ||
			json.type === 'projects' ||
			json.type === 'licenses'
		) {
			return new TabState({ type: json.type, id: json.id }, json.state ?? {}, json.pinned ?? false);
		}
		throw new Error(`Unknown tab type: ${(json as { type: string }).type}`);
	}
}

// ── Core ─────────────────────────────────────────────────────────────────────────────

export interface EditorJSON {
	tabs: TabJSON[];
	tabAccessOrderById: string[];
	focusOrder?: FocusTarget[];
	focused?: FocusTarget;
	flex?: number;
}

/**
 * EditorState Model
 *
 * This is a model designed to work within state.json
 * It tracks your active tabs within a given 'editor' ; for which you may have two (or more?)
 * in split-screen mode
 *
 * `this.tabs` is every open tab; `this.strip` is the ordered ones in the top bar, the rest are
 * the sidebar's, each marked with the `place` it belongs to
 *
 * tab actions, such as closing a tab or reordering it, are performed by the id of the underlying
 * handle rather than the index of the tab in .tabs
 */
class EditorState {
	tabs: TabState[] = $state([]);
	focused: FocusTarget | null = $state(null);
	flex: number = $state(1);
	session: Session | null = null;
	private tabAccessOrderById: string[] = $state([]); // reverse accessed order, last = most recent
	private focusOrder: FocusTarget[] = $state([]);
	private closedTabs: { tab: TabState; index: number }[] = [];

	constructor(json?: EditorJSON, tabs?: TabState[]) {
		this.focused = json?.focused ?? null;
		if (json?.tabAccessOrderById) this.tabAccessOrderById = json.tabAccessOrderById;
		if (json?.focusOrder)
			this.focusOrder = json.focusOrder.filter((t) => (t.kind as string) !== 'preview');
		if (json?.flex) this.flex = json.flex;
		if (tabs) this.tabs = tabs;
	}

	private sameTarget(a: FocusTarget, b: FocusTarget): boolean {
		if (a.kind !== b.kind) return false;
		if (a.kind === 'tab' && b.kind === 'tab') return a.id === b.id;
		return true;
	}

	private mostRecentValidFocus(): FocusTarget | null {
		for (let i = this.focusOrder.length - 1; i >= 0; i--) {
			const t = this.focusOrder[i];
			if (t.kind === 'settings' || t.kind === 'account' || t.kind === 'sources') return t;
			if (t.kind !== 'tab') continue;
			if (this.tabs.some((tab) => tab.id === t.id)) return t;
		}
		return null;
	}

	// ── Getters ─────────────────────────────────────────────────────────────────────────

	get strip(): TabState[] {
		return this.tabs.filter((t) => t.place === null);
	}

	private set strip(ordered: TabState[]) {
		this.tabs = [...this.tabs.filter((t) => t.place !== null), ...ordered];
	}

	get peer(): EditorState | null {
		return this.session?.editors.find((e) => e !== this) ?? null;
	}

	beside(): EditorState {
		return this.session?.beside(this) ?? this;
	}

	get focusedTab(): TabState | undefined {
		if (this.focused?.kind !== 'tab') return undefined;
		const id = this.focused.id;
		return this.tabs.find((v) => v.id === id);
	}

	get focusedDocument(): MarkdownHandle | undefined {
		const tab = this.focusedTab;
		return tab?.content.type === 'markdown' ? tab.content.handle : undefined;
	}

	get focusedView(): View | undefined {
		const tab = this.focusedTab;
		return tab?.content.type === 'view' ? tab.content.view : undefined;
	}

	isTabFocused(tab: FocusTarget): boolean {
		if (!this.focused || this.focused.kind !== tab.kind) return false;
		if (tab.kind === 'tab') {
			return this.focused.kind === 'tab' && this.focused.id === tab.id;
		}
		return true;
	}

	// ── Serialization ───────────────────────────────────────────────────────────────────

	static async loadFromJSON(json: EditorJSON): Promise<EditorState> {
		// dedupe by id to guard against corrupt state.json
		const seen = new Set<string>();
		const tabs: TabState[] = [];
		for (const tabJson of json.tabs ?? []) {
			const id =
				tabJson.tab_id ??
				(tabJson.type === 'markdown' || tabJson.type === 'pdf'
					? tabJson.handleId
					: tabJson.type === 'view'
						? tabJson.view.id
						: tabJson.type === 'view-ref'
							? tabJson.viewId
							: tabJson.id);
			if (seen.has(id)) continue;
			seen.add(id);
			try {
				const tab = await TabState.loadFromJSON(tabJson);
				tabs.push(tab);
			} catch (e) {
				console.error(`Failed to load tab ${id} from editor state json: ${e}`);
				continue;
			}
		}

		return new EditorState(json, tabs);
	}

	toJSON(): EditorJSON {
		return {
			tabs: this.tabs.map((t) => t.toJSON()),
			tabAccessOrderById: this.tabAccessOrderById,
			focusOrder: this.focusOrder,
			focused: this.focused ?? undefined,
			flex: this.flex
		};
	}

	// ── Tab actions ─────────────────────────────────────────────────────────────────────

	focusTab(tab: FocusTarget) {
		if (this.isTabFocused(tab)) return;
		this.focused = tab;
		if (tab.kind === 'tab') {
			// update accessed order: filter out id, then append to end to update order
			let accessedOrder = this.tabAccessOrderById.filter((v) => v != tab.id);
			accessedOrder.push(tab.id);
			this.tabAccessOrderById = accessedOrder;
		}
		this.focusOrder = [...this.focusOrder.filter((t) => !this.sameTarget(t, tab)), tab];
	}

	get shownPlace(): string | null {
		const tab = this.focusedTab;
		return tab ? (tab.place ?? TabState.idOf(tab.content)) : null;
	}

	private openPlace(fresh: TabState): boolean {
		const session = this.session;
		if (!session?.railed || !TabState.placeOf(fresh.content)) return false;
		const left = session.editors[0];
		session.activate(left, true);
		left.showPlace(fresh, true);
		return true;
	}

	showPlace(fresh: TabState, atStart = false) {
		const place = TabState.idOf(fresh.content);
		const holds = (t: TabState) => TabState.idOf(t.content) === place;
		let tab = this.tabs.find((t) => t.place === place);
		if (tab && !holds(tab) && (atStart || tab === this.focusedTab))
			return this.showInTab(tab, fresh.content);
		tab ??= this.strip.find(holds);
		if (!tab) {
			tab = new TabState(fresh.content, fresh.state, false, uuidv4());
			tab.place = place;
			this.tabs.push(tab);
		}
		this.focusTab({ kind: 'tab', id: tab.id });
	}

	/**
	 * A tab keeps its first content's id after it navigates on, so a new tab for that
	 * content takes a fresh id, rather than being dropped as that tab's duplicate.
	 */
	openTab(tab: TabState): TabState {
		const same = this.tabs.find((t) => t.id === tab.id);
		if (same && TabState.idOf(same.content) === TabState.idOf(tab.content)) return same;
		const added = same ? new TabState(tab.content, tab.state, tab.pinned, uuidv4()) : tab;
		this.tabs.push(added);
		return added;
	}

	insertTab(tab: TabState, index = this.strip.length) {
		if (!this.tabs.some((t) => t.id === tab.id)) {
			const pinned = this.pinnedCount;
			const at = tab.pinned ? Math.min(index, pinned) : Math.max(index, pinned);
			this.strip = this.strip.toSpliced(at, 0, tab);
		}
		this.focusTab({ kind: 'tab', id: tab.id });
	}

	// `state` is merged into the tab's own, e.g. a heading for the editor to jump to once it opens
	openDoc(doc: AnyDoc, state: Record<string, any> = {}) {
		const existing = this.strip.find((t) => TabState.idOf(t.content) === doc.id);
		const tab = existing ?? this.openTab(TabState.forDoc(doc));
		Object.assign(tab.state, state);
		this.focusTab({ kind: 'tab', id: tab.id });
	}

	duplicateTab(tab: TabState) {
		const copy = new TabState(tab.content, $state.snapshot(tab.state), false, uuidv4());
		this.insertTab(copy, this.strip.indexOf(tab) + 1);
	}

	openView(view: View) {
		if (this.openPlace(TabState.forView(view))) {
			const shown = this.session?.editors[0].focusedView;
			if (shown?.id === view.id) shown.state.folder = view.state.folder;
			return;
		}
		const existing = this.strip.find((t) => TabState.idOf(t.content) === view.id);
		// one tab per project: an open one moves to the folder asked for
		if (existing?.content.type === 'view') existing.content.view.state.folder = view.state.folder;
		const tab = existing ?? this.openTab(TabState.forView(view));
		this.focusTab({ kind: 'tab', id: tab.id });
	}

	// a tab navigates like a browser tab: it keeps its slot and its identity, remembering where it
	// was so the reader can go back, even if that content is open elsewhere
	showViewInTab(tab: TabState, view: View) {
		if (this.session?.railed && TabState.placeOf({ type: 'view', view }))
			return this.openView(view);
		this.showInTab(tab, { type: 'view', view });
	}

	replaceViewInTab(tab: TabState, view: View) {
		this.swapContent(tab, { type: 'view', view }, tab.state);
	}

	showDocInTab(tab: TabState, doc: AnyDoc, state: Record<string, any> = {}) {
		this.showInTab(tab, TabState.docContent(doc), state);
	}

	showSetupInTab(tab: TabState, state: Record<string, any> = {}) {
		this.showInTab(tab, { type: 'new', id: uuidv4() }, state);
	}

	private showInTab(tab: TabState, content: TabContent, state: Record<string, any> = {}) {
		if (TabState.idOf(content) === TabState.idOf(tab.content)) return;
		tab.history.push({ content: tab.content, state: tab.state });
		tab.forward = [];
		this.swapContent(tab, content, { ...TabState.recall(content), ...state });
	}

	goBack(tab: TabState) {
		if (tab.pageNav?.back()) return;
		const prev = tab.history.pop();
		if (!prev) return;
		tab.forward.push({ content: tab.content, state: tab.state });
		this.swapContent(tab, prev.content, prev.state);
	}

	goForward(tab: TabState) {
		if (tab.pageNav?.forward()) return;
		const next = tab.forward.pop();
		if (!next) return;
		tab.history.push({ content: tab.content, state: tab.state });
		this.swapContent(tab, next.content, next.state);
	}

	openDetail(content: TabContent, origin: string) {
		const id = TabState.idOf(content);
		const open = this.strip.find((t) => !t.detail && TabState.idOf(t.content) === id);
		if (open) return this.focusTab({ kind: 'tab', id: open.id });
		let tab = this.strip.find((t) => t.detail === origin);
		if (!tab) {
			tab = new TabState(content, TabState.recall(content), false, uuidv4());
			this.openTab(tab);
		}
		tab.detail = origin;
		tab.history = [];
		tab.forward = [];
		this.swapContent(tab, content, TabState.recall(content));
	}

	private swapContent(tab: TabState, content: TabContent, state: Record<string, any>) {
		TabState.remember(tab.content, tab.state);
		tab.content = content;
		tab.state = state;
		this.focusTab({ kind: 'tab', id: tab.id });
	}

	openNewTab() {
		const tab = TabState.forNew();
		this.openTab(tab);
		this.focusTab({ kind: 'tab', id: tab.id });
	}

	// the landing page; one of it, focused if it's already open
	openHome() {
		if (this.openPlace(TabState.forHome())) return;
		const existing = this.strip.find((t) => t.content.type === 'home');
		const tab = existing ?? this.openTab(TabState.forHome());
		this.focusTab({ kind: 'tab', id: tab.id });
	}

	openShared() {
		if (this.openPlace(TabState.forShared())) return;
		const tab = this.openTab(TabState.forShared());
		this.focusTab({ kind: 'tab', id: tab.id });
	}

	openProjects() {
		if (this.openPlace(TabState.forProjects())) return;
		const existing = this.strip.find((t) => t.content.type === 'projects');
		const tab = existing ?? this.openTab(TabState.forProjects());
		this.focusTab({ kind: 'tab', id: tab.id });
	}

	openLicenses() {
		const tab = this.openTab(TabState.forLicenses());
		this.focusTab({ kind: 'tab', id: tab.id });
	}

	recentTargets(): FocusTarget[] {
		const open = (t: FocusTarget) =>
			t.kind === 'tab' ? this.tabs.some((tab) => tab.id === t.id) : t.kind !== 'search';
		const recent = this.focusOrder.filter(open).reverse();
		const now = this.focused;
		const unseen = this.strip
			.filter((tab) => !recent.some((t) => t.kind === 'tab' && t.id === tab.id))
			.map((tab): FocusTarget => ({ kind: 'tab', id: tab.id }));
		const rest = [...recent, ...unseen];
		return now && open(now) ? [now, ...rest.filter((t) => !this.sameTarget(t, now))] : rest;
	}

	focusAdjacentTab(delta: number) {
		const strip = this.strip;
		const count = strip.length;
		if (count === 0) return;
		const f = this.focused;
		const cur = f?.kind === 'tab' ? strip.findIndex((t) => t.id === f.id) : -1;
		const base = cur === -1 ? (delta > 0 ? -1 : 0) : cur;
		this.focusTab({ kind: 'tab', id: strip[(base + delta + count) % count].id });
	}

	/**
	 * Swap the tab `oldId` for `tab` in place
	 */
	replaceTab(oldId: string, tab: TabState) {
		const held = this.tabs.find((t) => t.id === oldId && t.place !== null);
		if (this.session?.railed && tab.content.type === 'view' && TabState.placeOf(tab.content)) {
			if (held?.back) {
				this.goBack(held);
				held.forward = [];
			}
			this.openView(tab.content.view);
			if (!held) this.closeTab(oldId, false);
			return;
		}
		if (held) {
			TabState.remember(held.content, held.state);
			held.content = tab.content;
			held.state = tab.state;
			return;
		}
		const existing = this.tabs.find((t) => t.id === tab.id && t.id !== oldId);
		if (existing) {
			this.closeTab(oldId, false);
			this.focusTab({ kind: 'tab', id: existing.id });
			return;
		}
		const idx = this.tabs.findIndex((t) => t.id === oldId);
		if (idx === -1) {
			this.openTab(tab);
		} else {
			this.tabs[idx] = tab;
		}
		this.tabAccessOrderById = this.tabAccessOrderById.map((id) => (id === oldId ? tab.id : id));
		this.focusOrder = this.focusOrder.map((t) =>
			t.kind === 'tab' && t.id === oldId ? { kind: 'tab', id: tab.id } : t
		);
		if (this.focused?.kind === 'tab' && this.focused.id === oldId) {
			this.focused = { kind: 'tab', id: tab.id };
		}
	}

	closeTab(id: string, remember = true) {
		const tab = this.tabs.find((v) => v.id === id);
		if (!tab) return;
		const idx = this.strip.indexOf(tab);
		TabState.remember(tab.content, tab.state);

		if (remember && idx !== -1) {
			this.closedTabs.push({ tab, index: idx });
			if (this.closedTabs.length > 25) this.closedTabs.shift();
		}

		this.tabs = this.tabs.filter((t) => t !== tab);
		this.tabAccessOrderById = this.tabAccessOrderById.filter((v) => v != id);
		this.focusOrder = this.focusOrder.filter((t) => !(t.kind === 'tab' && t.id === id));

		if (this.focused?.kind === 'tab' && this.focused.id === id) {
			const prev = this.mostRecentValidFocus();
			const strip = this.strip;
			if (prev) {
				this.focused = prev;
			} else if (strip.length > 0) {
				this.focused = {
					kind: 'tab',
					id: strip[Math.min(Math.max(idx, 0), strip.length - 1)].id
				};
			} else {
				this.focused = null;
			}
		}
	}

	reopenClosedTab() {
		const entry = this.closedTabs.pop();
		if (!entry) return;
		if (this.tabs.some((t) => t.id === entry.tab.id)) {
			this.focusTab({ kind: 'tab', id: entry.tab.id });
			return;
		}
		const idx = Math.min(entry.index, this.strip.length);
		this.strip = this.strip.toSpliced(idx, 0, entry.tab);
		this.focusTab({ kind: 'tab', id: entry.tab.id });
	}

	moveTab(fromIndex: number, toIndex: number) {
		if (fromIndex === toIndex) return;
		const strip = this.strip;
		const [tab] = strip.splice(fromIndex, 1);
		strip.splice(toIndex, 0, tab);
		this.strip = strip;
	}

	get pinnedCount(): number {
		return this.tabs.filter((t) => t.pinned).length;
	}

	reorderTab(fromIndex: number, toIndex: number, pinned: boolean) {
		const strip = this.strip;
		const [tab] = strip.splice(fromIndex, 1);
		tab.pinned = pinned;
		const pinnedRem = strip.filter((t) => t.pinned).length;
		const dest = pinned
			? Math.min(Math.max(toIndex, 0), pinnedRem)
			: Math.min(Math.max(toIndex, pinnedRem), strip.length);
		strip.splice(dest, 0, tab);
		this.strip = strip;
	}

	togglePin(id: string) {
		const strip = this.strip;
		const idx = strip.findIndex((t) => t.id === id);
		if (idx === -1) return;
		const [tab] = strip.splice(idx, 1);
		tab.pinned = !tab.pinned;
		const pinnedRem = strip.filter((t) => t.pinned).length;
		strip.splice(pinnedRem, 0, tab);
		this.strip = strip;
	}

	isPinned(id: string): boolean {
		return this.tabs.find((t) => t.id === id)?.pinned ?? false;
	}

	/** Close all unpinned tabs (pinned tabs are kept). */
	closeUnpinned() {
		const toClose = this.strip.filter((t) => !t.pinned).map((t) => t.id);
		for (const id of toClose) this.closeTab(id);
	}

	/**
	 * returns TabState instances in reverse accessed order (last is most recent) within editor
	 *
	 * lazily cleans up previously removed tabs from this.tabAccessOrderById
	 */
	cleanTabsAccessedOrder(): TabState[] {
		let tabsAccessedOrder: TabState[] = [];
		let missingTabsIndexes: number[] = [];
		for (const [i, id] of this.tabAccessOrderById.entries()) {
			let tabIndex = this.tabs.findIndex((v) => v.id === id);
			if (tabIndex === -1) {
				// queue remove referenced tab from this.tabAccessOrderById (sync)
				missingTabsIndexes.push(i);
			} else {
				tabsAccessedOrder.push(this.tabs[tabIndex]);
			}
		}
		// clean missing tabs
		this.tabAccessOrderById = this.tabAccessOrderById.filter(
			(_, i) => !missingTabsIndexes.includes(i)
		);

		return tabsAccessedOrder;
	}
}

export default EditorState;
