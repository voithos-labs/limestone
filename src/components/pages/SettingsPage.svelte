<script lang="ts">
	import { invoke } from '@tauri-apps/api/core';
	import {
		addSourceRequest,
		describeError,
		reportError,
		settingsRequest
	} from '#lib/overlays.svelte.js';
	import {
		resetAllSettings,
		getAppInfo,
		getSetting,
		setSetting,
		SETTINGS_REGISTRY,
		settingEquals,
		type AppInfo,
		type SettingCategory,
		type SettingDef,
		type SettingValue
	} from '#lib/models/Settings.svelte.js';
	import { ACCENT_PRESETS, resolveAccent } from '#lib/services/theme.svelte.js';
	import {
		externalSync,
		getDefaultSourceId,
		listSources,
		setDefaultSource,
		sourceName,
		type Source
	} from '#lib/models/Source.js';
	import { select } from '#lib/services/db.js';
	import {
		accountStatus,
		changePassword,
		displayName,
		setDisplayName,
		cloudAccount,
		clearStorageTrash,
		confirmEmail,
		deleteAccount,
		deleteCloudSource,
		disableCloudSync,
		enableCloudSync,
		mergeIntoCloud,
		CloudTwin,
		joinCloudSource,
		listCloudSources,
		syncNow,
		listSessions,
		requestPasswordReset,
		requestSignInCode,
		requestAccountDeletion,
		resendConfirmation,
		resetPassword,
		signIn,
		signInWithCode,
		signOut,
		signOutEverywhereElse,
		signOutSession,
		signUp,
		storageOverview,
		type AccountStatus,
		type StorageOverview,
		type CloudSource,
		type CloudSession
	} from '#lib/services/cloud.js';
	import { cloudStatus, STUCK, type StuckWhy } from '#lib/services/cloudStatus.svelte.js';
	import Doc from '#lib/models/Doc.js';
	import View from '#lib/models/View.svelte.js';
	import { openPath } from '@tauri-apps/plugin-opener';
	import SourceDialog from '../dialogs/SourceDialog.svelte';
	import SourceRemoval from '../dialogs/SourceRemoval.svelte';
	import SourceMenu from '../dialogs/SourceMenu.svelte';
	import ChangePasswordDialog from '../dialogs/ChangePasswordDialog.svelte';
	import ConfirmDialog from '../dialogs/ConfirmDialog.svelte';
	import DeleteAccountDialog from '../dialogs/DeleteAccountDialog.svelte';
	import Toggle from '../ui/Toggle.svelte';
	import SyncDetails, { type SyncWarning } from '../ui/SyncDetails.svelte';
	import SyncMark from '../ui/SyncMark.svelte';
	import Avatar from '../ui/Avatar.svelte';
	import ProfileDialog from '../dialogs/ProfileDialog.svelte';
	import FolderStyleTiles from '../ui/FolderStyleTiles.svelte';
	import { updater } from '#lib/services/updater.svelte.js';
	import Menu from '../ui/Menu.svelte';
	import { open as openDialog } from '@tauri-apps/plugin-dialog';
	import ScrollThumb from '../ui/ScrollThumb.svelte';
	import type { MenuEntry, MenuItem } from '#lib/overlays.svelte.js';
	import type Session from '#lib/models/Session.svelte.js';
	import type { ThemeEntry, ViewTab } from '#lib/models/Session.svelte.js';
	import {
		actions,
		keyTokens,
		keysFor,
		specFromEvent,
		keyCapture,
		SHORTCUT_CATEGORIES,
		type Action
	} from '#lib/shortcuts.js';
	import { onDestroy, onMount, untrack, type Component } from 'svelte';
	import {
		RotateCcw,
		Search,
		ChevronDown,
		SlidersHorizontal,
		Palette,
		Copy,
		Check,
		FolderPlus,
		FolderInput,
		EllipsisVertical,
		X,
		Keyboard,
		PenLine,
		LayoutGrid,
		AppWindow,
		FileText,
		Compass,
		Eye,
		ArrowUp,
		RotateCw,
		Scale,
		Plus,
		UserRound,
		KeyRound,
		LogOut,
		ArrowRight,
		Monitor,
		MonitorX,
		Cloud,
		CloudAlert,
		CloudCheck,
		CloudOff,
		HardDrive,
		Trash2,
		FolderOpen,
		House,
		ArrowLeft,
		Paperclip
	} from '@lucide/svelte';
	import { appDataDir } from '@tauri-apps/api/path';

	let {
		viewTab,
		session,
		page
	}: { viewTab: ViewTab; session: Session; page?: 'account' | 'sources' } = $props();

	// sent here to add a source (the bookmark menu). An effect rather than a flag read at mount:
	// the page may already be open, in which case there is no mount to read it
	$effect(() => {
		if (!addSourceRequest.pending || !hosts(SOURCES)) return;
		addSourceRequest.take();
		activeSection = SOURCES;
		addSource();
	});

	const settings = $derived(session.settings);
	const GENERAL = 'general';
	const SOURCES = 'sources';
	const SHORTCUTS = 'shortcuts';
	const ACCOUNT = 'account';
	const CUSTOM = 'custom';
	const registryTabs = SETTINGS_REGISTRY.filter((c) => c.id !== SOURCES);
	const sourcesCategory = SETTINGS_REGISTRY.find((c) => c.id === SOURCES);
	const sectionIds = [GENERAL, ...registryTabs.map((c) => c.id), SHORTCUTS, SOURCES, ACCOUNT];
	const railed = $derived(settings.get<boolean>('appearance.sidebar') ?? true);

	function hosts(section: string): boolean {
		if (page) return page === section;
		return !(railed && (section === SOURCES || section === ACCOUNT));
	}

	let activeSection = $state('');
	let contentEl: HTMLElement | null = $state(null);
	let themes: ThemeEntry[] = $state([]);
	let customKeys: string[] = $state([]);
	let confirmingReset = $state(false);
	let resetBusy = $state(false);
	function openNotices() {
		session.editors[0]?.openLicenses();
	}

	let activeCategory = $derived(SETTINGS_REGISTRY.find((c) => c.id === activeSection));
	const categoryGroups = $derived.by(() => {
		const groups: { label: string; defs: SettingDef[] }[] = [];
		for (const def of activeCategory?.settings ?? []) {
			if (def === modeDef) continue;
			const label = def.group ?? '';
			let group = groups.find((g) => g.label === label);
			if (!group) groups.push((group = { label, defs: [] }));
			group.defs.push(def);
		}
		return groups;
	});

	// ── Settings search ───────────────────────────────────────────────────────
	let searchQuery = $state('');
	let headerWidth = $state(0);
	let bookWidths: Record<string, number> = $state({});
	let isSearching = $derived(searchQuery.trim().length > 0);

	function matchesQuery(haystack: string): boolean {
		const tokens = searchQuery.trim().toLowerCase().split(/\s+/);
		const hay = haystack.toLowerCase();
		return tokens.every((t) => hay.includes(t));
	}

	const appearanceCategory = SETTINGS_REGISTRY.find((c) => c.id === 'appearance') ?? null;

	let themeMatches = $derived(
		searchQuery.trim().length > 0 && matchesQuery('Appearance Theme Active color theme accent')
	);

	let searchGroups = $derived.by((): { category: SettingCategory; defs: SettingDef[] }[] => {
		if (!searchQuery.trim()) return [];
		const groups: { category: SettingCategory; defs: SettingDef[] }[] = [];
		for (const category of SETTINGS_REGISTRY) {
			const defs = category.settings.filter((def) =>
				matchesQuery(`${category.label} ${def.label} ${def.key} ${def.description ?? ''}`)
			);
			const themed = themeMatches && category === appearanceCategory;
			if (defs.length > 0 || themed) groups.push({ category, defs });
		}
		return groups;
	});

	let resultCount = $derived(
		searchGroups.reduce((n, g) => n + g.defs.length, 0) + (themeMatches ? 2 : 0)
	);

	const allSections: MenuItem[] = [
		{ value: GENERAL, label: 'General', icon: SlidersHorizontal },
		...registryTabs.map((c) => ({
			value: c.id,
			label: c.label,
			icon: c.id === 'appearance' ? Palette : c.id === 'editor' ? PenLine : undefined
		})),
		{ value: SHORTCUTS, label: 'Shortcuts', icon: Keyboard },
		{ value: SOURCES, label: 'Sources', icon: FolderInput },
		{ value: ACCOUNT, label: 'Account', icon: UserRound }
	];
	const sectionItems = $derived(allSections.filter((i) => hosts(i.value)));

	let currentItem = $derived(sectionItems.find((i) => i.value === activeSection));

	let sectionMenuOpen = $state(false);
	let sectionAnchor: HTMLElement | null = $state(null);

	function onSectionSelect(value: string) {
		sectionMenuOpen = false;
		selectSection(value);
	}

	// ── General tab ────────────────────────────────────────────────────────────
	let appInfo: AppInfo | null = $state(null);
	let keyCopied = $state(false);

	const updateStatus = $derived.by(() => {
		switch (updater.phase) {
			case 'checking':
				return 'Checking for updates…';
			case 'up-to-date':
				return "You're on the latest version.";
			case 'available':
				return `Limestone ${updater.version} is ready to install.`;
			case 'downloading':
				return `Downloading… ${Math.round(updater.progress * 100)}%`;
			case 'installing':
				return 'Installing. Limestone will restart.';
			case 'error':
				return updater.error || 'Update check failed.';
			default:
				return 'Check whether a newer version is available.';
		}
	});

	async function loadGeneral() {
		try {
			appInfo = await getAppInfo();
		} catch (e) {
			console.error('app info failed', e);
		}
	}

	let copyTimer: ReturnType<typeof setTimeout> | null = null;

	async function copyDeviceKey() {
		if (!appInfo) return;
		try {
			await navigator.clipboard.writeText(appInfo.device_key);
			keyCopied = true;
			if (copyTimer) clearTimeout(copyTimer);
			copyTimer = setTimeout(() => (keyCopied = false), 1400);
		} catch (e) {
			console.error('copy failed', e);
		}
	}

	// ── Sources tab ──────────────────────────────────────────────────────────
	let sources: Source[] = $state([]);
	let sourceCounts: Record<string, number> = $state({});
	let sourceError = $state('');

	let dialogOpen = $state(false);
	let dialogMode: 'create' | 'edit' = $state('create');
	let dialogSource: Source | null = $state(null);

	let alsoSynced: Record<string, string> = $state({});

	async function loadSources() {
		sources = (await listSources()).filter((s) => !cloudStatus.guest(s.id));
		void Promise.all(
			sources.map(async (s) => [s.id, await externalSync(s.path).catch(() => null)] as const)
		).then((found) => {
			alsoSynced = Object.fromEntries(found.filter(([, tool]) => tool)) as Record<string, string>;
		});
		defaultSourceId = await getDefaultSourceId();
		for (const s of sources) countSource(s.id);
		void loadCloudSources();
	}

	const flat = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
	let internalRoot = $state('');
	void appDataDir().then((dir) => (internalRoot = `${flat(dir)}/synced/`));
	const internal = (s: Source) => internalRoot !== '' && flat(s.path).startsWith(internalRoot);

	let cloudSources: CloudSource[] = $state([]);
	let cloudFailed = $state(false);
	let adding: string | null = $state(null);

	async function loadCloudSources() {
		cloudFailed = false;
		if (!cloudStatus.signedIn) {
			cloudSources = [];
			return;
		}
		try {
			cloudSources = await listCloudSources();
		} catch {
			cloudFailed = true;
		}
	}

	let cloudMenuOpen = $state(false);
	let cloudMenuAnchor: HTMLElement | null = $state(null);
	let menuCloud: CloudSource | null = $state(null);
	const cloudMenuItems: MenuEntry[] = [
		{ value: 'add', label: 'Sync to this device', icon: HardDrive },
		{ value: 'folder', label: 'Sync to a folder…', icon: FolderOpen },
		{ kind: 'divider' },
		{ value: 'delete', label: 'Delete from cloud', icon: Trash2, danger: true }
	];

	function openCloudMenu(c: CloudSource, e: MouseEvent) {
		menuCloud = c;
		cloudMenuAnchor = e.currentTarget as HTMLElement;
		cloudMenuOpen = true;
	}

	async function onCloudMenu(value: string) {
		cloudMenuOpen = false;
		const c = menuCloud;
		if (!c) return;
		if (value === 'add') return addToDevice(c);
		if (value === 'folder') {
			const path = await openDialog({ directory: true, multiple: false });
			if (typeof path === 'string') await addToDevice(c, path);
			return;
		}
		const name = c.title || 'Untitled';
		askSource({
			title: `Delete ${name} from all your devices?`,
			body: `${name} is removed from your account. Other devices move their copy to their ${BIN}, or keep it and stop syncing if it has unsynced changes or sits in a folder you chose.`,
			action: 'Delete',
			danger: true,
			run: () => deleteCloudSource(c.id)
		});
	}

	async function addToDevice(c: CloudSource, path?: string) {
		sourceError = '';
		adding = c.id;
		try {
			await joinCloudSource(c, path);
		} catch (e) {
			sourceError = describeError(e, "That source couldn't be added to this device.");
		}
		adding = null;
		await loadSources();
	}

	let defaultSourceId: string | null = $state(null);

	$effect(() => {
		const count = [...cloudStatus.synced].filter((id) => !cloudStatus.guest(id)).length;
		untrack(() => {
			if (activeSection && count !== sources.filter((s) => s.synced).length) void loadSources();
		});
	});

	const countedAt = new Map<string, number>();

	$effect(() => {
		for (const s of sources) {
			const at = cloudStatus.sources.get(s.id)?.at;
			if (!at || countedAt.get(s.id) === at) continue;
			countedAt.set(s.id, at);
			untrack(() => void countSource(s.id));
		}
	});

	async function toggleDefaultSource(s: Source) {
		try {
			await setDefaultSource(s.id === defaultSourceId ? null : s.id);
			defaultSourceId = await getDefaultSourceId();
		} catch (e) {
			sourceError = describeError(e, "Your home source couldn't be changed.");
		}
	}

	async function countSource(id: string) {
		try {
			const [row] = await select<{ c: number }>(
				`SELECT COUNT(*) as c
                     FROM documents
                     WHERE source_id = ?1
                       AND deleted_at IS NULL`,
				[id]
			);
			sourceCounts[id] = row?.c ?? 0;
		} catch {
			/* leave count unknown */
		}
	}

	function addSource() {
		sourceError = '';
		dialogMode = 'create';
		dialogSource = null;
		dialogOpen = true;
	}

	function editSource(s: Source) {
		sourceError = '';
		dialogMode = 'edit';
		dialogSource = s;
		dialogOpen = true;
	}

	const BIN = navigator.userAgent.includes('Windows') ? 'Recycle Bin' : 'Trash';

	interface SourceAsk {
		title: string;
		body: string;
		action: string;
		danger: boolean;
		run: () => Promise<void>;
		other?: string;
		runOther?: () => Promise<void>;
		failed?: string;
	}

	let ask: SourceAsk | null = $state(null);
	let askOpen = $state(false);

	function askSource(next: SourceAsk) {
		sourceError = '';
		ask = next;
		askOpen = true;
	}

	async function runAsk(run = ask?.run) {
		const current = ask;
		if (!current || !run) return;
		try {
			await run();
		} catch (e) {
			const fallback =
				current.failed ??
				(current.danger
					? "That source couldn't be deleted. Check your connection and try again."
					: "That source couldn't be removed.");
			sourceError = describeError(e, fallback);
		}
		await loadSources();
	}

	let removal: ReturnType<typeof SourceRemoval> | undefined = $state();

	async function revealSource(s: Source) {
		try {
			await openPath(s.path);
		} catch (e) {
			console.error('reveal failed', e);
		}
	}

	const offDevice = $derived(cloudSources.filter((c) => !sources.some((s) => s.id === c.id)));

	const overall = $derived.by(() => {
		if (!cloudStatus.signedIn) {
			return {
				kind: cloudStatus.expired ? 'paused' : 'local',
				title: cloudStatus.expired ? 'You were signed out' : 'Sync is off',
				detail: 'Sign in to use your notes on every device',
				action: 'Sign in'
			};
		}
		const mine = sources.filter((s) => cloudStatus.synced.has(s.id));
		if (!mine.length) {
			return {
				kind: 'local',
				title: 'Nothing is synced yet',
				detail: "Turn on sync from a source's menu"
			};
		}
		const entries = mine.map((s) => cloudStatus.sources.get(s.id));
		const count = mine.reduce((sum, s) => sum + (sourceCounts[s.id] ?? 0), 0);
		const place = mine.length === 1 ? '1 source' : `${mine.length} sources`;
		const detail = `${count.toLocaleString()} ${count === 1 ? 'note' : 'notes'} in ${place}`;
		if (entries.some((e) => e?.phase === 'unconfirmed')) {
			return {
				kind: 'paused',
				title: 'Confirm your email to start syncing',
				detail,
				action: 'Open account'
			};
		}
		const stuck = entries.reduce((sum, e) => sum + (e?.stuck.length ?? 0), 0);
		if (stuck) {
			const title = stuck === 1 ? "1 note isn't synced" : `${stuck} notes aren't synced`;
			return { kind: 'attention', title, detail };
		}
		const states = mine.map((s) => ({ s, sync: cloudStatus.summary(s.id) }));
		const trouble =
			states.find((x) => x.sync.kind === 'attention') ??
			states.find((x) => x.sync.kind === 'paused');
		if (trouble) {
			const where = mine.length > 1 ? sourceName(trouble.s) : detail;
			return { kind: trouble.sync.kind, title: trouble.sync.label, detail: where };
		}
		const syncing = states.find((x) => x.sync.kind === 'syncing');
		if (syncing) {
			return { kind: 'syncing', title: 'Syncing…', detail, syncing: syncing.s.id };
		}
		return { kind: 'synced', title: 'Everything is synced', detail };
	});

	let sourceQuery = $state('');
	const sourceTokens = $derived(sourceQuery.trim().toLowerCase().split(/\s+/).filter(Boolean));
	const foundSources = $derived(sources.filter((s) => found(`${sourceName(s)} ${s.path}`)));
	const foundCloud = $derived(offDevice.filter((c) => found(c.title || 'Untitled')));

	function found(text: string): boolean {
		const lower = text.toLowerCase();
		return sourceTokens.every((token) => lower.includes(token));
	}

	const SHADES = [0.6, 0.5, 0.4];

	const shelf = $derived(
		sources
			.filter((s) => sourceCounts[s.id])
			.map((s, i) => {
				const count = sourceCounts[s.id];
				const entry = cloudStatus.sources.get(s.id);
				const synced =
					cloudStatus.signedIn && cloudStatus.synced.has(s.id) && entry?.phase !== 'unconfirmed';
				const stuck = synced ? Math.min(count, entry?.stuck.length ?? 0) : 0;
				const notes = `${count.toLocaleString()} ${count === 1 ? 'note' : 'notes'}`;
				const state = !synced
					? ', only on this device'
					: stuck
						? `, ${stuck.toLocaleString()} not synced`
						: '';
				return {
					source: s,
					count,
					synced,
					stuck,
					shade: SHADES[i % SHADES.length],
					label: `${sourceName(s)}: ${notes}${state}`
				};
			})
	);

	const catFace = $derived(
		overall.kind === 'synced'
			? '^.^'
			: overall.kind === 'attention'
				? 'O.O'
				: overall.kind === 'syncing'
					? 'o.o'
					: '-.-'
	);

	async function openSource(s: Source) {
		if (session.missingSources.has(s.id)) return editSource(s);
		try {
			session.editors[0]?.openView(await View.forUnit(`folder:${s.id}:`, sourceName(s)));
		} catch (e) {
			sourceError = describeError(e, `${sourceName(s)} couldn't be opened.`);
		}
	}

	let srcMenuOpen = $state(false);
	let srcMenuAnchor: HTMLElement | null = $state(null);
	let menuSource: Source | null = $state(null);

	function openSourceMenu(s: Source, anchor: HTMLElement | null) {
		menuSource = s;
		srcMenuAnchor = anchor;
		srcMenuOpen = true;
	}

	onMount(async () => {
		themes = await session.listThemes();
		accentSetting = (await getSetting<string>('appearance.accent')) ?? 'default';
		const saved = viewTab.state?.activeSection;
		activeSection =
			page ?? (saved && sectionIds.includes(saved) && hosts(saved) ? saved : sectionIds[0]);
		loadSources();
		loadGeneral();
		loadAccount();
	});

	$effect(() => {
		if (!settingsRequest.section || !activeSection || !hosts(settingsRequest.section)) return;
		const section = settingsRequest.take();
		if (section && sectionIds.includes(section)) untrack(() => selectSection(section));
	});

	const DEFAULT_SERVER = 'https://api.limestone.app';
	const SYNC_ART = [
		'           ___',
		'          (___)',
		'   ____',
		' _\\___ \\  |\\_/|',
		'\\     \\ \\/ , , \\ ___',
		' \\__   \\ \\ ="= //|||\\',
		'  |===  \\/____)_)||||',
		'  \\______|    | |||||',
		'      _/_|  | | =====',
		'     (_/  \\_)_) snd',
		'  _________________',
		' (                _)',
		"  (__   '          )",
		'    (___    _____)',
		"        '--'"
	].join('\n');
	const PASSWORD_MIN = 8;
	type AuthMode =
		'sign-in' | 'sign-up' | 'reset-request' | 'reset-code' | 'code-request' | 'code-enter';

	let account = $state<{ url: string; email: string; id: string } | null>(null);
	let accountLoaded = $state(false);
	let status = $state<AccountStatus | null>(null);
	let statusError = $state('');
	let authMode = $state<AuthMode>('code-request');
	let nameOpen = $state(false);
	let nameSaved = $state('');
	let authEmail = $state('');
	let authPassword = $state('');
	let authCode = $state('');
	let authBusy = $state(false);
	let authError = $state('');
	let authNotice = $state('');
	let sessions = $state<CloudSession[]>([]);
	let sessionsError = $state('');
	let manageBusy = $state(false);
	let passwordOpen = $state(false);
	let passwordDone = $state(false);
	let deleteOpen = $state(false);

	const codeStep = $derived(authMode === 'reset-code' || authMode === 'code-enter');
	const withPassword = $derived(
		authMode === 'sign-in' || authMode === 'sign-up' || authMode === 'reset-code'
	);

	const authReady = $derived.by(() => {
		const email = authEmail.trim().length > 0;
		const fresh = authPassword.length >= PASSWORD_MIN;
		if (authMode === 'sign-in') return email && authPassword.length > 0;
		if (authMode === 'sign-up') return email && fresh;
		if (authMode === 'reset-request' || authMode === 'code-request') return email;
		if (authMode === 'code-enter') return authCode.length === 6;
		return fresh && authCode.length === 6;
	});

	const planLabel = $derived(`${status?.plan_name ?? 'Very Human'} plan`);

	let storage: StorageOverview | null = $state(null);
	let storageError = $state('');
	let allFiles = $state(false);
	let trashAskOpen = $state(false);
	const FILES_SHOWN = 5;

	async function loadStorage() {
		try {
			storage = await storageOverview();
			storageError = '';
		} catch (e) {
			storageError = describeAuth(e);
		}
	}

	let stuckSource: Source | null = $state(null);
	let stuckNotes: { id: string; title: string; rel_path: string; why: StuckWhy }[] = $state([]);
	let stuckBusy = $state(false);

	function sourceWarnings(s: Source): SyncWarning[] {
		if (!alsoSynced[s.id] || !cloudStatus.synced.has(s.id)) return [];
		return [
			{
				title: `Also synced by ${alsoSynced[s.id]}`,
				detail: 'Two sync tools on one folder can create duplicate notes.'
			}
		];
	}

	function stuckCount(id: string): number {
		return cloudStatus.sources.get(id)?.stuck.length ?? 0;
	}

	async function loadStuck(s: Source) {
		const real = cloudStatus.sources.get(s.id)?.stuck ?? [];
		type Found = { id: string; title: string; rel_path: string };
		const rows = await select<Found>(
			`SELECT id, title, rel_path
                 FROM documents
                 WHERE source_id = ?1
                   AND id IN (SELECT value FROM json_each(?2))`,
			[s.id, JSON.stringify(real.map((r) => r.id))]
		).catch(() => []);
		const found = new Map(rows.map((r) => [r.id, r]));
		stuckNotes = real.map(({ id, why }) => ({
			id,
			why,
			title: found.get(id)?.title ?? 'Untitled note',
			rel_path: found.get(id)?.rel_path ?? ''
		}));
	}

	function openStuck(s: Source) {
		stuckSource = s;
		stuckNotes = [];
		void loadStuck(s);
	}

	async function retryStuck() {
		const s = stuckSource;
		if (!s || stuckBusy) return;
		stuckBusy = true;
		try {
			await syncNow(s.id);
		} catch (e) {
			sourceError = describeError(e, "Sync couldn't run just now.");
		} finally {
			stuckBusy = false;
			if (stuckSource?.id === s.id) await loadStuck(s);
		}
	}

	async function retrySync(s: Source) {
		try {
			await syncNow(s.id);
		} catch (e) {
			sourceError = describeError(e, "Sync couldn't run just now.");
		}
	}

	async function openStuckNote(id: string, title: string) {
		try {
			session.editors[0]?.openDoc(await Doc.load(id));
		} catch (e) {
			sourceError = describeError(e, `${title} couldn't be opened.`);
		}
	}

	async function emptyTrash() {
		let failed = '';
		try {
			await clearStorageTrash();
		} catch (e) {
			failed = describeAuth(e);
		}
		await loadStatus();
		if (failed) storageError = failed;
	}

	const storageParts = $derived.by(() => {
		if (!storage) return [];
		const whole = storage.limit > 0 ? storage.limit : storage.used;
		if (whole <= 0) return [];
		const parts = storage.sources
			.filter((x) => x.bytes > 0)
			.map((x, i) => ({
				id: x.id,
				title: x.title || 'Untitled',
				bytes: x.bytes,
				share: x.bytes / whole,
				shade: Math.max(0.3, 1 - i * 0.22),
				trash: false
			}));
		if (storage.trash > 0) {
			parts.push({
				id: 'trash',
				title: 'Trash',
				bytes: storage.trash,
				share: storage.trash / whole,
				shade: 1,
				trash: true
			});
		}
		return parts;
	});

	const storageFiles = $derived.by(() => {
		const all = storage;
		if (!all) return [];
		return all.largest.slice(0, allFiles ? undefined : FILES_SHOWN).map((f) => {
			const cut = f.rel_path.lastIndexOf('/');
			const source = all.sources.find((x) => x.id === f.source_id)?.title || 'Untitled';
			return {
				...f,
				name: f.rel_path.slice(cut + 1),
				place: cut > 0 ? `${source} / ${f.rel_path.slice(0, cut)}` : source
			};
		});
	});

	function byteSize(bytes: number): string {
		const units = ['B', 'KB', 'MB', 'GB', 'TB'];
		let n = bytes;
		let i = 0;
		while (n >= 1024 && i < units.length - 1) {
			n /= 1024;
			i++;
		}
		return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
	}

	function describeAuth(e: unknown): string {
		if (e instanceof TypeError)
			return "The server couldn't be reached. Check your connection and the server address.";
		const message = e instanceof Error ? e.message : '';
		if (!message || /failed with|answered/i.test(message))
			return 'The server had a problem. Try again in a moment.';
		if (/too many/i.test(message)) return 'Too many attempts. Send a new code and try again.';
		if (/otp|code/i.test(message))
			return /expired/i.test(message)
				? 'That code has expired. Send a new one and try again.'
				: "That code isn't right. Check the email and try again.";
		if (/session|authenticate/i.test(message))
			return 'For security, sign out and back in, then try again.';
		return message.endsWith('.') ? message : `${message}.`;
	}

	async function loadAccount() {
		account = await cloudAccount();
		accountLoaded = true;
		if (account) return loadStatus();
		status = null;
		storage = null;
		storageError = '';
		allFiles = false;
		sessions = [];
		passwordDone = false;
		deleteOpen = false;
		passwordOpen = false;
		const kept = await getSetting<{ url?: string; email?: string }>('cloud');
		if (kept?.email && !authEmail) authEmail = kept.email;
		if (cloudStatus.expired) authNotice = 'You were signed out. Sign in again to keep syncing.';
	}

	$effect(() => {
		const signedIn = cloudStatus.signedIn;
		untrack(() => {
			if (accountLoaded && signedIn !== !!account) void loadAccount();
		});
	});

	async function loadStatus() {
		statusError = '';
		try {
			status = await accountStatus();
		} catch (e) {
			statusError = describeAuth(e);
			return;
		}
		if (status) {
			void loadName();
			if (status.confirmed) void loadStorage();
			return loadSessions();
		}
		await loadAccount();
	}

	async function loadName() {
		nameSaved = await displayName().catch(() => nameSaved);
	}

	async function saveName(value: string) {
		const next = value.trim().slice(0, 80);
		if (next === nameSaved) return;
		await setDisplayName(next);
		nameSaved = next;
	}

	function setAuthMode(mode: AuthMode) {
		authMode = mode;
		authError = '';
		authNotice = '';
		authPassword = '';
		authCode = '';
	}

	async function submitAuth(e: SubmitEvent) {
		e.preventDefault();
		if (authBusy || !authReady) return;
		authBusy = true;
		authError = '';
		authNotice = '';
		const url = DEFAULT_SERVER;
		const email = authEmail.trim();
		try {
			if (authMode === 'reset-request') {
				await requestPasswordReset(url, email);
				setAuthMode('reset-code');
				authNotice = `If ${email} has an account, a 6-digit code is on its way.`;
				return;
			}
			if (authMode === 'code-request') {
				await requestSignInCode(url, email);
				setAuthMode('code-enter');
				authNotice = `A 6-digit code is on its way to ${email}.`;
				return;
			}
			if (authMode === 'sign-in') await signIn(url, email, authPassword);
			else if (authMode === 'sign-up') await signUp(url, email, authPassword);
			else if (authMode === 'code-enter') await signInWithCode(url, email, authCode);
			else await resetPassword(url, email, authCode, authPassword);
			setAuthMode('code-request');
			await loadAccount();
		} catch (err) {
			authError = describeAuth(err);
		} finally {
			authBusy = false;
		}
	}

	function onCodeInput(e: Event, submit: boolean) {
		const input = e.target as HTMLInputElement;
		authCode = input.value.replace(/\D/g, '').slice(0, 6);
		input.value = authCode;
		if (submit && authCode.length === 6) void submitCode();
	}

	async function submitCode() {
		if (authBusy || authCode.length !== 6) return;
		authBusy = true;
		authError = '';
		authNotice = '';
		try {
			await confirmEmail(authCode);
			authCode = '';
			await loadStatus();
		} catch (e) {
			authError = describeAuth(e);
		} finally {
			authBusy = false;
		}
	}

	async function resendCode() {
		authError = '';
		authNotice = '';
		try {
			if (account) await resendConfirmation();
			else if (authMode === 'code-enter') await requestSignInCode(DEFAULT_SERVER, authEmail.trim());
			else await requestPasswordReset(DEFAULT_SERVER, authEmail.trim());
			authNotice = `A new code was sent to ${account?.email ?? authEmail.trim()}.`;
		} catch (e) {
			authError = describeAuth(e);
		}
	}

	async function signOutAction() {
		authBusy = true;
		try {
			await signOut();
		} catch (e) {
			console.error('sign out failed', e);
		}
		authBusy = false;
		setAuthMode('code-request');
		await loadAccount();
	}

	const syncBlocked = $derived(
		!account ? 'Sign in to sync' : status && !status.confirmed ? 'Confirm your email to sync' : null
	);

	async function toggleSync(s: Source) {
		if (syncBlocked) return selectSection(ACCOUNT);
		const syncing = cloudStatus.synced.has(s.id);
		try {
			if (syncing) await disableCloudSync(s.id);
			else await enableCloudSync(s.id);
		} catch (e) {
			if (e instanceof CloudTwin) return askMerge(s, e.source);
			sourceError = describeError(
				e,
				syncing ? "Sync couldn't be turned off." : "Sync couldn't be turned on."
			);
		}
		await loadSources();
	}

	function askMerge(s: Source, twin: CloudSource) {
		const name = twin.title || 'Untitled';
		const here = sources.some((x) => x.id === twin.id);
		askSource({
			title: `Merge with ${name}?`,
			body: here
				? `This folder is a copy of ${name}, which is already on this device. Merging moves its notes into ${name} and removes this folder. If a note differs, both versions are kept.`
				: `This folder is a copy of ${name}, which is already in your cloud. Merging keeps them as one source, in this folder.`,
			action: 'Merge',
			danger: false,
			run: () => mergeIntoCloud(s.id, twin),
			other: 'Keep separate',
			runOther: () => enableCloudSync(s.id, true),
			failed: "Sync couldn't be turned on."
		});
	}

	function deviceName(agent: string): string {
		if (/windows/i.test(agent)) return 'Windows';
		if (/android/i.test(agent)) return 'Android';
		if (/iphone|ipad/i.test(agent)) return 'iOS';
		if (/mac os|macintosh/i.test(agent)) return 'Mac';
		if (/linux/i.test(agent)) return 'Linux';
		return 'Unknown device';
	}

	function dayLabel(iso: string): string {
		return new Date(iso).toLocaleDateString(undefined, {
			day: 'numeric',
			month: 'short',
			year: 'numeric'
		});
	}

	async function loadSessions() {
		try {
			const rows = await listSessions();
			sessions = rows.sort(
				(a, b) => Number(b.current) - Number(a.current) || b.createdAt.localeCompare(a.createdAt)
			);
			sessionsError = '';
		} catch (e) {
			sessionsError = describeAuth(e);
		}
	}

	async function endSessions(id?: string) {
		if (manageBusy) return;
		manageBusy = true;
		let failed = '';
		try {
			await (id ? signOutSession(id) : signOutEverywhereElse());
		} catch (e) {
			failed = describeAuth(e);
		}
		await loadSessions();
		if (failed) sessionsError = failed;
		manageBusy = false;
	}

	async function savePassword(current: string, next: string) {
		await changePassword(current, next);
		passwordDone = true;
		void loadSessions();
	}

	async function deleteWithCode(code: string) {
		await deleteAccount(code);
		setAuthMode('code-request');
		await loadAccount();
		authNotice = 'Your account and its cloud copy were deleted.';
	}

	// ── Accent ───────────────────────────────────────────────────────────────
	let accentSetting = $state('default');

	const themeType = $derived(session.themeType);
	const activeThemeName = $derived(
		themes.find((t) => t.key === session.activeTheme)?.name ?? session.activeTheme
	);
	const modeDef = $derived(
		appearanceCategory?.settings.find((d) => d.key === 'appearance.mode') ?? null
	);
	const accentIsCustom = $derived(accentSetting.startsWith('#'));

	function swatchColor(key: string): string {
		return resolveAccent(key, themeType)?.accent ?? 'transparent';
	}

	async function setAccent(value: string) {
		accentSetting = value;
		await setSetting('appearance.accent', value);
		await session.applyCurrentTheme();
	}

	let customDebounce: ReturnType<typeof setTimeout> | null = null;

	function onCustomAccent(e: Event) {
		const hex = (e.target as HTMLInputElement).value;
		if (customDebounce) clearTimeout(customDebounce);
		customDebounce = setTimeout(() => setAccent(hex), 120);
	}

	function saveTabState() {
		if (!viewTab.state) viewTab.state = {};
		viewTab.state.activeSection = activeSection;
		session.persist();
	}

	function selectSection(section: string) {
		if (!hosts(section)) return settingsRequest.open(section);
		activeSection = section;
		stuckSource = null;
		searchQuery = '';
		confirmingReset = false;
		stopCapture();
		saveTabState();
		if (section === ACCOUNT) void loadAccount();
	}

	// ── Shortcuts tab ─────────────────────────────────────────────────────────
	let editing = $state<{ action: Action; index: number } | null>(null);
	let draftSpec = $state<string | null>(null);

	const editingExisting = $derived(
		!!editing && editing.index < keysFor(editing.action, settings).length
	);

	const draftConflict = $derived.by(() => {
		if (!editing || !draftSpec) return null;
		for (const a of actions) {
			const keys = keysFor(a, settings);
			for (let i = 0; i < keys.length; i++) {
				if (keys[i] !== draftSpec) continue;
				if (a.id === editing.action.id && i === editing.index) continue;
				return a;
			}
		}
		return null;
	});

	const CATEGORY_ICON: Record<string, Component> = {
		global: LayoutGrid,
		tabs: AppWindow,
		documents: FileText,
		navigation: Compass,
		views: Eye
	};

	const groupedShortcuts = $derived(
		SHORTCUT_CATEGORIES.map((cat) => ({
			cat,
			items: actions.filter((a) => a.category === cat.id)
		})).filter((g) => g.items.length > 0)
	);

	function setActionKeys(action: Action, keys: string[]) {
		const map = $state.snapshot(settings.get<Record<string, string[]>>('shortcuts')) ?? {};
		if (settingEquals(keys, action.defaultKeys ?? [])) delete map[action.id];
		else map[action.id] = keys;
		settings.set('shortcuts', map);
	}

	function startCapture(action: Action, index: number) {
		editing = { action, index };
		draftSpec = keysFor(action, settings)[index] ?? null;
		keyCapture.active = true;
	}

	function stopCapture() {
		editing = null;
		draftSpec = null;
		keyCapture.active = false;
	}

	function saveBinding() {
		if (editing && draftSpec) {
			const keys = [...keysFor(editing.action, settings)];
			keys[editing.index] = draftSpec;
			setActionKeys(editing.action, keys);
		}
		stopCapture();
	}

	function removeBinding() {
		if (editing) {
			const keys = [...keysFor(editing.action, settings)];
			keys.splice(editing.index, 1);
			setActionKeys(editing.action, keys);
		}
		stopCapture();
	}

	onDestroy(stopCapture);

	function onCaptureKey(e: KeyboardEvent) {
		if (!editing) return;
		if (e.key === 'Escape') return stopCapture();
		const bare = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
		if (e.key === 'Enter' && bare) return saveBinding();
		e.preventDefault();
		e.stopPropagation();
		const spec = specFromEvent(e);
		if (spec) draftSpec = spec;
	}

	function setValue(def: SettingDef, value: SettingValue) {
		settings.set(def.key, value);
	}

	async function resetOne(def: SettingDef) {
		customKeys = customKeys.filter((k) => k !== def.key);
		await settings.reset(def.key);
	}

	function commitNumber(def: SettingDef, e: Event) {
		const input = e.target as HTMLInputElement;
		let n = Number(input.value);
		if (isNaN(n)) {
			input.value = String(settings.get<number>(def.key));
			return;
		}
		if (def.min !== undefined) n = Math.max(def.min, n);
		if (def.max !== undefined) n = Math.min(def.max, n);
		input.value = String(n);
		setValue(def, n);
	}

	function applySelect(def: SettingDef, v: string) {
		if (v === CUSTOM) {
			if (!customKeys.includes(def.key)) customKeys.push(def.key);
			return;
		}
		customKeys = customKeys.filter((k) => k !== def.key);
		const option = def.options?.find((o) => String(o.value) === v);
		if (option) setValue(def, option.value);
		else if (def.installedFonts) setValue(def, v);
	}

	// ── App-styled dropdowns (native <select> option lists can't match our menus) ─
	let themeMenuOpen = $state(false);
	let themeAnchor: HTMLElement | null = $state(null);
	const themeItems = $derived<MenuEntry[]>(
		themes.filter((t) => t.type === themeType).map((t) => ({ value: t.key, label: t.name }))
	);

	let installedFonts: string[] = $state([]);
	invoke<string[]>('list_fonts')
		.then((names) => (installedFonts = names.filter(fontLoads)))
		.catch((e) => console.error('list fonts failed', e));

	function fontLoads(name: string): boolean {
		const pen = document.createElement('canvas').getContext('2d');
		if (!pen) return true;
		const width = (family: string) => {
			pen.font = `40px ${family}`;
			return pen.measureText('mmmwwiillQg&@1234').width;
		};
		return ['monospace', 'serif'].some((g) => width(`'${name}', ${g}`) !== width(g));
	}

	const fontStack = (name: string) => `'${name}', system-ui, sans-serif`;

	function fontItems(def: SettingDef): MenuEntry[] {
		const presets = (def.options ?? []).map((o) => ({
			value: String(o.value),
			label: o.label,
			font: String(o.value)
		}));
		const listed = new Set(presets.map((p) => p.label));
		const current = String(settings.get(def.key));
		const others = installedFonts
			.filter((name) => !listed.has(name) && !/['\\]/.test(name))
			.map((name) => ({ value: fontStack(name), label: name, font: fontStack(name) }));
		if (![...presets, ...others].some((o) => o.value === current))
			presets.push({ value: current, label: selectLabel(def), font: current });
		return others.length
			? [...presets, { kind: 'divider', section: 'On this computer' }, ...others]
			: presets;
	}

	function selectLabel(def: SettingDef): string {
		const value = settings.get(def.key);
		const option = def.options?.find((o) => o.value === value);
		if (option) return option.label;
		return def.installedFonts
			? String(value).split(',')[0].replace(/['"]/g, '').trim()
			: String(value);
	}

	let selectMenuOpen = $state(false);
	let selectAnchor: HTMLElement | null = $state(null);
	let openSelectDef: SettingDef | null = $state(null);

	const openSelectItems = $derived.by((): MenuEntry[] => {
		const def = openSelectDef;
		if (!def) return [];
		if (def.installedFonts) return fontItems(def);
		const items: MenuEntry[] = (def.options ?? []).map((o) => ({
			value: String(o.value),
			label: o.label
		}));
		if (def.allowCustom) items.push({ value: CUSTOM, label: 'Custom…' });
		return items;
	});

	const openSelectValue = $derived.by(() => {
		const def = openSelectDef;
		if (!def) return '';
		const value = settings.get(def.key);
		const inOptions = (def.options ?? []).some((o) => o.value === value);
		const showCustom = def.allowCustom && (customKeys.includes(def.key) || !inOptions);
		return showCustom ? CUSTOM : String(value);
	});

	function openSelect(def: SettingDef, e: MouseEvent) {
		if (selectMenuOpen && openSelectDef === def) {
			selectMenuOpen = false;
			return;
		}
		openSelectDef = def;
		selectAnchor = e.currentTarget as HTMLElement;
		selectMenuOpen = true;
	}

	function onSelectMenu(v: string) {
		selectMenuOpen = false;
		if (openSelectDef) applySelect(openSelectDef, v);
	}

	async function confirmResetAll() {
		resetBusy = true;
		try {
			await resetAllSettings();
			await settings.load();
			customKeys = [];
			confirmingReset = false;
		} catch (e) {
			reportError(e, "Settings couldn't be reset.", confirmResetAll);
		}
		resetBusy = false;
	}
</script>

{#snippet groupHead(label: string, icon?: Component, trailing?: import('svelte').Snippet)}
	{@const Icon = icon}
	<div class="group-head">
		<span class="group-label">
			{#if Icon}<Icon size={12} strokeWidth={1.75} />{/if}
			{label}
		</span>
		<span class="rule"></span>
		{#if trailing}{@render trailing()}{/if}
	</div>
{/snippet}

{#snippet themeItem()}
	<div class="row">
		<div class="row-info">
			<span class="row-label">Theme</span>
			<span class="row-desc">Active color theme.</span>
		</div>
		<div class="row-control">
			<button
				class="chip-select"
				type="button"
				bind:this={themeAnchor}
				onclick={() => (themeMenuOpen = !themeMenuOpen)}
			>
				<span class="chip-select-value">{activeThemeName}</span>
				<ChevronDown size={13} strokeWidth={2} />
			</button>
		</div>
	</div>
{/snippet}

{#snippet accentItem()}
	<div class="row">
		<div class="row-info">
			<span class="row-label">Accent</span>
			<span class="row-desc">Accent color, applied over the active theme.</span>
		</div>
		<div class="row-control">
			<div class="accent-row">
				<button
					class="accent-swatch default-swatch"
					class:active={accentSetting === 'default'}
					type="button"
					title="Theme default"
					onclick={() => setAccent('default')}
				></button>
				{#each Object.entries(ACCENT_PRESETS) as [key, preset] (key)}
					<button
						class="accent-swatch"
						class:active={accentSetting === key}
						type="button"
						title={preset.name}
						style:background={swatchColor(key)}
						onclick={() => setAccent(key)}
					></button>
				{/each}
				<label
					class="accent-swatch custom"
					class:active={accentIsCustom}
					title="Custom"
					style:background={accentIsCustom ? accentSetting : undefined}
				>
					<input
						type="color"
						value={accentIsCustom ? accentSetting : '#C56836'}
						oninput={onCustomAccent}
					/>
					{#if !accentIsCustom}<Plus size={11} strokeWidth={2.25} />{/if}
				</label>
			</div>
		</div>
	</div>
{/snippet}

{#snippet numberField(def: SettingDef)}
	<span class="chip-input" class:has-unit={def.unit}>
		<input
			type="number"
			min={def.min}
			max={def.max}
			step={def.step}
			value={settings.get<number>(def.key)}
			onchange={(e) => commitNumber(def, e)}
		/>
		{#if def.unit}<span class="unit">{def.unit}</span>{/if}
	</span>
{/snippet}

{#snippet settingItem(def: SettingDef)}
	{@const modified = settings.isModified(def.key)}
	<div class="row">
		<div class="row-info">
			<span class="row-label">
				{#if def.icon}<def.icon size={13} strokeWidth={1.75} />{/if}
				{def.label}
				{#if modified}
					<button
						class="row-reset"
						type="button"
						title="Reset to default"
						onclick={() => resetOne(def)}
					>
						<RotateCcw size={11} strokeWidth={2} />
					</button>
				{/if}
			</span>
			{#if def.description}
				<span class="row-desc">{def.description}</span>
			{/if}
		</div>
		<div class="row-control">
			{#if def.control === 'toggle'}
				<Toggle
					bind:checked={() => settings.get<boolean>(def.key) ?? false, (v) => setValue(def, v)}
				/>
			{:else if def.control === 'stepper'}
				{@render numberField(def)}
			{:else if def.control === 'select'}
				{@const value = settings.get(def.key)}
				{@const inOptions = (def.options ?? []).some((o) => o.value === value)}
				{@const showCustom = def.allowCustom && (customKeys.includes(def.key) || !inOptions)}
				{#if showCustom}
					{@render numberField(def)}
				{/if}
				<button class="chip-select" type="button" onclick={(e) => openSelect(def, e)}>
					<span
						class="chip-select-value"
						style:font-family={def.installedFonts ? String(value) : null}
					>
						{showCustom ? 'Custom' : selectLabel(def)}
					</span>
					<ChevronDown size={13} strokeWidth={2} />
				</button>
			{/if}
		</div>
	</div>
{/snippet}

{#snippet combo(spec: string)}
	{#each keyTokens(spec) as tok, t (t)}
		{#if t > 0}<span class="key-plus">+</span>{/if}
		<kbd class="keycap">{tok}</kbd>
	{/each}
{/snippet}

{#snippet searchChip(placeholder: string, get: () => string, set: (v: string) => void)}
	<label class="search-chip">
		<Search size={14} strokeWidth={1.75} />
		<input
			class="search-input"
			type="text"
			{placeholder}
			aria-label={placeholder}
			bind:value={get, set}
			onkeydown={(e) => {
				if (e.key !== 'Escape') return;
				if (get()) set('');
				else e.currentTarget.blur();
			}}
		/>
		{#if get()}
			<button class="search-clear" type="button" aria-label="Clear search" onclick={() => set('')}>
				<X size={12} strokeWidth={2} />
			</button>
		{/if}
	</label>
{/snippet}

{#snippet sourcesBar()}
	{#if page}<span class="who-name">Sources</span>{/if}
	{@render searchChip(
		'Search sources',
		() => sourceQuery,
		(v) => {
			sourceQuery = v;
			stuckSource = null;
		}
	)}
	<button class="pill-btn" type="button" onclick={addSource}>
		<FolderPlus size={14} strokeWidth={1.75} />
		Add source
	</button>
{/snippet}

{#snippet identity()}
	<Avatar seed={account?.id ?? ''} name={nameSaved || (account?.email ?? '')} size={26} />
	<span class="who-name">{nameSaved || account?.email}</span>
	{#if nameSaved}<span class="who-email">{account?.email}</span>{/if}
{/snippet}

{#snippet sendArrow(label: string)}
	<button
		class="go"
		type="submit"
		title={label}
		aria-label={label}
		disabled={authBusy || !authReady}
	>
		<ArrowRight size={18} strokeWidth={2} />
	</button>
{/snippet}

<svelte:window
	onkeydowncapture={onCaptureKey}
	onfocus={() => activeSection === ACCOUNT && statusError && void loadStatus()}
/>

<div
	class="settings-page"
	class:solo={!!page}
	class:headed={page === SOURCES || (page === ACCOUNT && !!account)}
	class:sourced={page === SOURCES}
>
	{#if !page}
		<div class="settings-top">
			<div
				class="bar"
				class:narrow={headerWidth > 0 && headerWidth < 760}
				bind:clientWidth={headerWidth}
			>
				<div class="section-tabs">
					{#each sectionItems as item (item.value)}
						{@const Icon = item.icon}
						<button
							class="section-tab"
							class:active={activeSection === item.value && !isSearching}
							type="button"
							onclick={() => selectSection(item.value)}
						>
							{#if Icon}<Icon size={14} strokeWidth={1.75} />{/if}
							<span>{item.label}</span>
						</button>
					{/each}
				</div>
				<button
					class="section-select"
					type="button"
					bind:this={sectionAnchor}
					onclick={() => (sectionMenuOpen = !sectionMenuOpen)}
				>
					{#if currentItem?.icon}
						{@const Icon = currentItem.icon}
						<Icon size={14} strokeWidth={1.75} />
					{/if}
					<span>{currentItem?.label ?? ''}</span>
					<ChevronDown size={13} strokeWidth={2} />
				</button>

				{@render searchChip(
					'Search settings',
					() => searchQuery,
					(v) => (searchQuery = v)
				)}
			</div>
		</div>
	{/if}

	{#if page === SOURCES}
		<header class="who">
			<div class="who-inner">{@render sourcesBar()}</div>
		</header>
	{:else if page === ACCOUNT && account}
		<header class="who">
			<div class="who-inner">{@render identity()}</div>
		</header>
	{/if}

	<div class="settings-body" bind:this={contentEl}>
		<div class="settings-inner">
			{#if isSearching}
				{#if resultCount === 0}
					<p class="empty">Nothing matches “{searchQuery.trim()}”</p>
				{:else}
					{#each searchGroups as group (group.category.id)}
						<section class="group">
							{@render groupHead(group.category.label)}
							{#if themeMatches && group.category === appearanceCategory}
								{@render themeItem()}
								{@render accentItem()}
							{/if}
							{#each group.defs as def (def.key)}
								{@render settingItem(def)}
							{/each}
						</section>
					{/each}
				{/if}
			{:else if activeSection === GENERAL}
				<section class="group">
					{@render groupHead('Limestone')}
					<div class="row">
						<div class="row-info">
							<span class="row-label">Version</span>
							<span class="row-desc">{updateStatus}</span>
							{#if updater.phase === 'downloading'}
								<span class="progress">
									<span class="progress-bar" style:width="{Math.round(updater.progress * 100)}%"
									></span>
								</span>
							{/if}
						</div>
						<div class="row-control">
							<code class="mono">{appInfo?.version ?? '…'}</code>
							{#if updater.phase === 'available'}
								<button class="chip-btn primary" type="button" onclick={() => updater.install()}>
									<ArrowUp size={13} strokeWidth={2.25} />
									Install {updater.version}
								</button>
							{:else if updater.phase === 'downloading' || updater.phase === 'installing'}
								<button class="chip-btn" type="button" disabled>
									{updater.phase === 'installing' ? 'Installing…' : 'Downloading…'}
								</button>
							{:else}
								<button
									class="chip-btn"
									type="button"
									disabled={updater.busy}
									onclick={() => updater.check()}
								>
									<RotateCw size={13} strokeWidth={2} />
									Check for updates
								</button>
							{/if}
						</div>
					</div>
					<div class="row">
						<div class="row-info">
							<span class="row-label">Automatic updates</span>
							<span class="row-desc">Download and install new versions on launch.</span>
						</div>
						<div class="row-control">
							<Toggle
								bind:checked={
									() => settings.get<boolean>('updates.auto_install') ?? false,
									(v) => settings.set('updates.auto_install', v)
								}
							/>
						</div>
					</div>
					<div class="row">
						<div class="row-info">
							<span class="row-label">Open source licenses</span>
							<span class="row-desc">Third-party components included in Limestone.</span>
						</div>
						<div class="row-control">
							<button class="chip-btn" type="button" onclick={openNotices}>
								<Scale size={13} strokeWidth={2} />
								View licenses
							</button>
						</div>
					</div>
				</section>

				<section class="group">
					{@render groupHead('Behavior')}
					<div class="row">
						<div class="row-info">
							<span class="row-label">Undo hints</span>
							<span class="row-desc">
								Show an Undo button for a few seconds after deleting a note.
							</span>
						</div>
						<div class="row-control">
							<Toggle
								bind:checked={
									() => settings.get<boolean>('general.action_hints') ?? true,
									(v) => settings.set('general.action_hints', v)
								}
							/>
						</div>
					</div>
					{#each sourcesCategory?.settings ?? [] as def (def.key)}
						{@render settingItem(def)}
					{/each}
				</section>

				<section class="group">
					{@render groupHead('Folders')}
					<FolderStyleTiles
						value={settings.get<string>('general.folders') ?? 'show'}
						onPick={(v) => settings.set('general.folders', v)}
					/>
				</section>

				<section class="group">
					{@render groupHead('This device')}
					<div class="row">
						<div class="row-info">
							<span class="row-label">Device key</span>
							<span class="row-desc">Local identifier for this device.</span>
						</div>
						<div class="row-control">
							<code class="mono">{appInfo?.device_key ?? '…'}</code>
							<button
								class="icon-btn"
								type="button"
								title="Copy device key"
								onclick={copyDeviceKey}
							>
								{#if keyCopied}
									<Check size={13} strokeWidth={2} />
								{:else}
									<Copy size={13} strokeWidth={1.75} />
								{/if}
							</button>
						</div>
					</div>
				</section>

				<div class="foot">
					{#if confirmingReset}
						<span class="foot-text">
							Restore every setting to its default? Sources and themes stay.
						</span>
						<button class="chip-btn quiet" type="button" onclick={() => (confirmingReset = false)}>
							Cancel
						</button>
						<button
							class="chip-btn danger"
							type="button"
							disabled={resetBusy}
							onclick={confirmResetAll}
						>
							Reset all
						</button>
					{:else}
						<button class="text-btn" type="button" onclick={() => (confirmingReset = true)}>
							<RotateCcw size={12} strokeWidth={2} />
							Reset all settings
						</button>
					{/if}
				</div>
			{:else if activeSection === SHORTCUTS}
				{#each groupedShortcuts as group (group.cat.id)}
					<section class="group">
						{@render groupHead(group.cat.label, CATEGORY_ICON[group.cat.id])}
						{#each group.items as action (action.id)}
							{@const keys = keysFor(action, settings)}
							{@const live = editing?.action.id === action.id ? editing : null}
							<div class="row shortcut" class:listening={!!live}>
								<div class="row-info">
									<span class="row-label">{action.title}</span>
									{#if live && draftConflict}
										<span class="row-desc conflict">
											{#if draftConflict.id === action.id}
												This command already has that binding.
											{:else}
												Also used by “{draftConflict.title}”.
											{/if}
										</span>
									{:else if live}
										<span class="row-desc">
											Press the keys you want. Enter saves, Escape cancels.
										</span>
									{/if}
								</div>
								<div class="row-control keys">
									{#if live}
										<span class="capture" class:empty={!draftSpec}>
											{#if draftSpec}
												{@render combo(draftSpec)}
											{:else}
												Press keys…
											{/if}
										</span>
										{#if editingExisting}
											<button class="chip-btn quiet remove" type="button" onclick={removeBinding}>
												Remove
											</button>
										{/if}
										<button class="chip-btn quiet" type="button" onclick={stopCapture}>
											Cancel
										</button>
										<button
											class="chip-btn primary"
											type="button"
											disabled={!draftSpec}
											onclick={saveBinding}
										>
											Save
										</button>
									{:else}
										<button
											class="chip-btn quiet add-bind"
											type="button"
											title="Add a binding"
											onclick={() => startCapture(action, keys.length)}
										>
											<Plus size={12} strokeWidth={2} />
											bind
										</button>
										{#each keys as key, i (i)}
											{#if i > 0}<span class="key-sep"></span>{/if}
											<button
												class="combo"
												type="button"
												title="Edit binding"
												onclick={() => startCapture(action, i)}
											>
												{@render combo(key)}
											</button>
										{/each}
									{/if}
								</div>
							</div>
						{/each}
					</section>
				{/each}
			{:else if activeSection === SOURCES}
				{#if !page}
					<div class="who-inline">{@render sourcesBar()}</div>
				{/if}
				{#if sourceError}
					<p class="source-error">{sourceError}</p>
				{/if}
				{#if stuckSource}
					{@const s = stuckSource}
					<div class="stuck-head">
						<button
							class="icon-btn"
							type="button"
							title="Back to sources"
							onclick={() => (stuckSource = null)}
						>
							<ArrowLeft size={15} strokeWidth={1.75} />
						</button>
						<div class="place-text">
							<span class="place-name">Not synced in {sourceName(s)}</span>
							<span class="place-path">Safe on this device, but not on your other devices yet</span>
						</div>
						<button class="pill-btn" type="button" disabled={stuckBusy} onclick={retryStuck}>
							<RotateCw size={14} strokeWidth={2} />
							{stuckBusy ? 'Trying…' : 'Try again'}
						</button>
					</div>
					{#each stuckNotes as n (n.id)}
						<div class="place">
							<button
								class="place-open"
								type="button"
								title={n.rel_path}
								onclick={() => openStuckNote(n.id, n.title)}
							>
								<FileText size={21} strokeWidth={1.6} />
								<span class="place-text">
									<span class="place-name">{n.title}</span>
									<span class="place-path">{STUCK[n.why]}</span>
								</span>
							</button>
						</div>
					{:else}
						<p class="empty">Everything in this source is synced</p>
					{/each}
				{:else}
					<div class="overall" class:warn={overall.kind === 'attention'}>
						<div class="overall-head">
							{#if overall.kind === 'synced'}
								<CloudCheck size={21} strokeWidth={1.6} />
							{:else if overall.kind === 'attention'}
								<CloudAlert size={21} strokeWidth={1.6} />
							{:else if overall.syncing}
								<SyncMark sourceId={overall.syncing} size={21} cloud />
							{:else if overall.kind === 'local'}
								<HardDrive size={21} strokeWidth={1.6} />
							{:else}
								<CloudOff size={21} strokeWidth={1.6} />
							{/if}
							<div class="place-text">
								<span class="overall-title">{overall.title}</span>
								<span class="place-path">{overall.detail}</span>
							</div>
							<pre class="cat" aria-hidden="true">{` /\\_/\\\n( ${catFace} )\n > ^ <`}</pre>
							{#if overall.action}
								<button class="pill-btn" type="button" onclick={() => selectSection(ACCOUNT)}>
									{overall.action}
								</button>
							{/if}
						</div>
						{#if shelf.length}
							<div class="shelf" class:busy={overall.kind === 'syncing'}>
								{#each shelf as b (b.source.id)}
									<button
										class="book"
										class:synced={b.synced}
										class:slim={bookWidths[b.source.id] <= 44}
										bind:clientWidth={bookWidths[b.source.id]}
										type="button"
										style:flex-grow={b.count}
										style:--shade={b.shade}
										title={b.label}
										aria-label={b.label}
										onclick={() => openSource(b.source)}
									>
										<span class="book-name">{sourceName(b.source)}</span>
										{#if b.stuck}
											<span class="book-stuck" style:width="{(b.stuck / b.count) * 100}%"></span>
										{/if}
									</button>
								{/each}
							</div>
						{/if}
					</div>
					{#each foundSources as s (s.id)}
						{@const missing = session.missingSources.has(s.id)}
						<div
							class="place"
							class:missing
							role="presentation"
							oncontextmenu={(e) => {
								e.preventDefault();
								openSourceMenu(s, e.currentTarget.querySelector('.icon-btn'));
							}}
						>
							<button class="place-open" type="button" title={s.path} onclick={() => openSource(s)}>
								<FolderInput size={20} strokeWidth={1.6} />
								<span class="place-text">
									<span class="place-title">
										<span class="place-name">{sourceName(s)}</span>
										{#if s.id === defaultSourceId}
											<span class="home-chip" title="New notes go here">
												<House size={11} strokeWidth={2} />
												Home
											</span>
										{/if}
									</span>
									<span class="place-path">
										{#if missing}
											Folder not found at {s.path}
										{:else if internal(s)}
											Stored in Limestone
										{:else}
											{s.path}
										{/if}
									</span>
								</span>
							</button>
							{#if stuckCount(s.id)}
								<button class="pill-btn stuck" type="button" onclick={() => openStuck(s)}>
									{stuckCount(s.id)} not synced
								</button>
							{/if}
							<SyncDetails
								sourceId={s.id}
								noteCount={sourceCounts[s.id]}
								warnings={sourceWarnings(s)}
							>
								<span class="count">
									{#if sourceCounts[s.id] === undefined}
										…
									{:else}
										{sourceCounts[s.id]}
									{/if}
								</span>
							</SyncDetails>
							<button
								class="icon-btn"
								type="button"
								title="More"
								onclick={(e) => openSourceMenu(s, e.currentTarget)}
							>
								<EllipsisVertical size={15} strokeWidth={1.75} />
							</button>
						</div>
					{:else}
						{#if !sourceTokens.length}
							<p class="empty">No sources yet. Add a folder of notes to get started.</p>
						{:else if !foundCloud.length}
							<p class="empty">Nothing matches “{sourceQuery.trim()}”</p>
						{/if}
					{/each}
					{#if foundCloud.length || (cloudFailed && !sourceTokens.length)}
						<h2 class="label cloud-label">Cloud</h2>
					{/if}
					{#if cloudFailed && !sourceTokens.length}
						<div class="cloud-failed">
							<p class="empty">Your cloud sources couldn't be loaded</p>
							<button class="pill-btn" type="button" onclick={loadCloudSources}>Try again</button>
						</div>
					{/if}
					{#each foundCloud as c (c.id)}
						<div class="place away">
							<div class="place-open">
								<Cloud size={21} strokeWidth={1.6} />
								<span class="place-text">
									<span class="place-name">{c.title || 'Untitled'}</span>
									<span class="place-path">Not on this device</span>
								</span>
							</div>
							<button
								class="pill-btn"
								type="button"
								disabled={adding !== null}
								onclick={() => addToDevice(c)}
							>
								{adding === c.id ? 'Syncing…' : 'Sync to this device'}
							</button>
							<button
								class="icon-btn"
								type="button"
								title="More"
								onclick={(e) => openCloudMenu(c, e)}
							>
								<EllipsisVertical size={15} strokeWidth={1.75} />
							</button>
						</div>
					{/each}
				{/if}
			{:else if activeSection === ACCOUNT}
				{#if accountLoaded && !account}
					<div class="welcome">
						<pre class="art" aria-hidden="true">{SYNC_ART}</pre>
						<h1 class="welcome-title">Your notes, on every device</h1>
						<p class="welcome-lead">
							{#if authMode === 'code-request'}
								Enter your email to sign in or create an account.
							{:else if authMode === 'sign-in'}
								Sign in with your email and password.
							{:else if authMode === 'sign-up'}
								Create an account with a password. Your notes stay on this device either way.
							{:else if authMode === 'reset-request'}
								Enter your email and a code to reset your password will be sent to it.
							{:else if authMode === 'code-enter'}
								Enter the code from the email to sign in.
							{:else}
								Enter the code from the email and choose a new password.
							{/if}
						</p>
						<form class="auth" novalidate onsubmit={submitAuth}>
							<div class="auth-line">
								{#if codeStep}
									<input
										class="auth-input code"
										type="text"
										inputmode="numeric"
										autocomplete="one-time-code"
										placeholder="000000"
										aria-label="Code"
										value={authCode}
										oninput={(e) => onCodeInput(e, false)}
									/>
								{:else}
									<input
										class="auth-input"
										type="email"
										autocomplete="username"
										placeholder="Email"
										aria-label="Email"
										bind:value={authEmail}
									/>
								{/if}
								{#if !withPassword}
									{@render sendArrow(authMode === 'code-enter' ? 'Sign in' : 'Send code')}
								{/if}
							</div>
							{#if withPassword}
								<div class="auth-line">
									<input
										class="auth-input"
										type="password"
										autocomplete={authMode === 'sign-in' ? 'current-password' : 'new-password'}
										placeholder={authMode === 'sign-in'
											? 'Password'
											: `New password, at least ${PASSWORD_MIN} characters`}
										aria-label={authMode === 'sign-in' ? 'Password' : 'New password'}
										bind:value={authPassword}
									/>
									{@render sendArrow(
										authMode === 'sign-in'
											? 'Sign in'
											: authMode === 'sign-up'
												? 'Create account'
												: 'Set password and sign in'
									)}
								</div>
							{/if}
							{#if authError}
								<p class="auth-msg error">{authError}</p>
							{:else if authNotice}
								<p class="auth-msg">{authNotice}</p>
							{/if}
							<div class="auth-actions">
								{#if authMode === 'sign-in'}
									<button class="text-btn" type="button" onclick={() => setAuthMode('sign-up')}>
										Create an account
									</button>
									<button
										class="text-btn"
										type="button"
										onclick={() => setAuthMode('code-request')}
									>
										Email me a code instead
									</button>
									<button
										class="text-btn"
										type="button"
										onclick={() => setAuthMode('reset-request')}
									>
										Forgot password?
									</button>
								{:else if authMode === 'code-request'}
									<button class="text-btn" type="button" onclick={() => setAuthMode('sign-in')}>
										Use a password instead
									</button>
								{:else}
									{#if codeStep}
										<button class="text-btn" type="button" onclick={resendCode}>
											Send a new code
										</button>
									{/if}
									<button
										class="text-btn"
										type="button"
										onclick={() =>
											setAuthMode(authMode === 'code-enter' ? 'code-request' : 'sign-in')}
									>
										Back
									</button>
								{/if}
							</div>
						</form>
					</div>
				{:else if account}
					{#if !page}
						<div class="who-inline">{@render identity()}</div>
					{/if}
					<div class="account">
						<div class="account-main">
							{#if statusError}
								<div class="line">
									<span class="line-error">{statusError}</span>
									<button class="pill-btn" type="button" onclick={loadStatus}>
										<RotateCw size={14} strokeWidth={2} />
										Retry
									</button>
								</div>
							{:else if !status}
								<p class="empty">Checking account…</p>
							{/if}
							{#if status && !status.confirmed}
								<h2 class="lead-title">Confirm your email</h2>
								<p class="lead-text">
									Enter the 6-digit code sent to {account.email}. Syncing starts once it's
									confirmed.
								</p>
								<div class="auth-line">
									<input
										class="auth-input code"
										type="text"
										inputmode="numeric"
										autocomplete="one-time-code"
										placeholder="000000"
										aria-label="Code"
										value={authCode}
										oninput={(e) => onCodeInput(e, true)}
										onkeydown={(e) => e.key === 'Enter' && submitCode()}
									/>
									<button
										class="go"
										type="button"
										title="Confirm"
										aria-label="Confirm"
										disabled={authBusy || authCode.length !== 6}
										onclick={submitCode}
									>
										<ArrowRight size={18} strokeWidth={2} />
									</button>
								</div>
								{#if authError}
									<p class="auth-msg error">{authError}</p>
								{:else if authNotice}
									<p class="auth-msg">{authNotice}</p>
								{/if}
								<button class="text-btn resend" type="button" onclick={resendCode}>
									Send a new code
								</button>
							{:else if status}
								<div class="usage-line">
									<span class="usage-used">{byteSize((storage ?? status.storage).used)}</span>
									<span class="usage-of">of {byteSize((storage ?? status.storage).limit)}</span>
									<span class="usage-plan">{planLabel}</span>
								</div>
								<div class="usage-bar">
									{#each storageParts as part (part.id)}
										<span
											class="usage-part"
											class:trash={part.trash}
											style:width="{part.share * 100}%"
											style:opacity={part.shade}
											title="{part.title}: {byteSize(part.bytes)}"
										></span>
									{/each}
								</div>
								<div class="usage-key">
									{#each storageParts as part (part.id)}
										<span class="key">
											<span class="key-dot" class:trash={part.trash} style:opacity={part.shade}
											></span>
											<span class="key-name">{part.title}</span>
											{#if part.trash}
												<button
													class="text-btn"
													type="button"
													title="Deleted files go for good after 30 days"
													onclick={() => (trashAskOpen = true)}
												>
													Empty
												</button>
											{/if}
											<span class="aside">{byteSize(part.bytes)}</span>
										</span>
									{/each}
								</div>
								{#if storageError}
									<div class="line">
										<span class="line-error">{storageError}</span>
										<button class="pill-btn" type="button" onclick={loadStorage}>
											<RotateCw size={14} strokeWidth={2} />
											Retry
										</button>
									</div>
								{/if}
								{#if storage?.largest.length}
									<h2 class="label">
										Largest files
										{#if storage.largest.length > FILES_SHOWN}
											<button class="text-btn" type="button" onclick={() => (allFiles = !allFiles)}>
												{allFiles ? 'Show fewer' : `Show all ${storage.largest.length}`}
											</button>
										{/if}
									</h2>
									{#each storageFiles as f (f.source_id + f.rel_path)}
										<div class="line" title={f.rel_path}>
											<Paperclip size={15} strokeWidth={1.75} />
											<span class="line-name">{f.name}</span>
											<span class="line-place">{f.place}{f.trashed ? ', in trash' : ''}</span>
											<span class="aside">{byteSize(f.size)}</span>
										</div>
									{/each}
								{/if}
							{/if}
						</div>
						<div class="account-side">
							{#if status}
								<section>
									<h2 class="label">Devices</h2>
									{#if sessionsError}<p class="line-error">{sessionsError}</p>{/if}
									{#each sessions as s (s.id)}
										<div class="line">
											<Monitor size={15} strokeWidth={1.75} />
											<span class="line-text">{deviceName(s.agent)}</span>
											{#if s.current}
												<span class="line-place">This device</span>
											{:else}
												<span class="line-place">since {dayLabel(s.createdAt)}</span>
												<button
													class="icon-btn end"
													type="button"
													title="Sign out this device"
													disabled={manageBusy}
													onclick={() => endSessions(s.id)}
												>
													<LogOut size={14} strokeWidth={1.75} />
												</button>
											{/if}
										</div>
									{/each}
								</section>
								{#if status.confirmed}
									<section>
										<h2 class="label">Settings</h2>
										<div class="line">
											<span class="line-text">Sync my settings</span>
											<span class="aside">
												<Toggle
													bind:checked={
														() => settings.get<boolean>('sync.settings') ?? true,
														(v) => settings.set('sync.settings', v)
													}
												/>
											</span>
										</div>
										<p class="fine">
											Mode, accent, text size, widths, window style and scale stay on this device.
										</p>
									</section>
								{/if}
							{/if}
							<section>
								<h2 class="label">Account</h2>
								{#if status}
									<button
										class="line act focus-line"
										type="button"
										onclick={() => (nameOpen = true)}
									>
										<PenLine size={15} strokeWidth={1.75} />
										{nameSaved ? 'Edit name' : 'Add a name'}
									</button>
									<button
										class="line act focus-line"
										type="button"
										title="Changing it signs out your other devices"
										onclick={() => (passwordOpen = true)}
									>
										<KeyRound size={15} strokeWidth={1.75} />
										Change password
									</button>
									{#if passwordDone}
										<p class="fine">Password changed. Your other devices were signed out.</p>
									{/if}
									{#if sessions.length > 1}
										<button
											class="line act focus-line"
											type="button"
											disabled={manageBusy}
											onclick={() => endSessions()}
										>
											<MonitorX size={15} strokeWidth={1.75} />
											Sign out other devices
										</button>
									{/if}
								{/if}
								<button
									class="line act focus-line"
									type="button"
									disabled={authBusy}
									onclick={signOutAction}
								>
									<LogOut size={15} strokeWidth={1.75} />
									Sign out
								</button>
								{#if status}
									<button
										class="line act danger focus-line"
										type="button"
										onclick={() => (deleteOpen = true)}
									>
										<Trash2 size={15} strokeWidth={1.75} />
										Delete account
									</button>
								{/if}
							</section>
						</div>
					</div>
				{/if}
			{:else if activeCategory}
				{#each categoryGroups as group, i (group.label)}
					<section class="group">
						{#if group.label}{@render groupHead(group.label)}{/if}
						{#if activeCategory.id === 'appearance' && i === 0}
							{#if modeDef}{@render settingItem(modeDef)}{/if}
							{@render themeItem()}
							{@render accentItem()}
						{/if}
						{#each group.defs as def (def.key)}
							{@render settingItem(def)}
						{/each}
					</section>
				{/each}
			{/if}
		</div>
	</div>
	<ScrollThumb scroller={contentEl} top={12} />
</div>

<Menu
	bind:open={sectionMenuOpen}
	anchor={sectionAnchor}
	items={sectionItems}
	selected={activeSection}
	onSelect={onSectionSelect}
	minWidth={200}
/>

<Menu
	bind:open={themeMenuOpen}
	anchor={themeAnchor}
	items={themeItems}
	selected={session.activeTheme}
	onSelect={(v) => {
		themeMenuOpen = false;
		session.setTheme(v).catch((e) => console.error('set theme failed', e));
	}}
	minWidth={148}
/>

<Menu
	bind:open={selectMenuOpen}
	anchor={selectAnchor}
	items={openSelectItems}
	selected={openSelectValue}
	onSelect={onSelectMenu}
	searchable={!!openSelectDef?.installedFonts}
	placeholder="Search fonts"
	maxWidth={280}
	minWidth={148}
/>

<Menu
	bind:open={cloudMenuOpen}
	anchor={cloudMenuAnchor}
	items={cloudMenuItems}
	onSelect={onCloudMenu}
	minWidth={180}
/>

<SourceMenu
	bind:open={srcMenuOpen}
	anchor={srcMenuAnchor}
	source={menuSource}
	{defaultSourceId}
	missing={!!menuSource && session.missingSources.has(menuSource.id)}
	minWidth={180}
	onConfigure={editSource}
	onReveal={revealSource}
	onToggleDefault={toggleDefaultSource}
	{syncBlocked}
	onToggleSync={toggleSync}
	onRetry={retrySync}
	onRemove={(s) => removal?.remove(s)}
	onDelete={(s) => removal?.erase(s)}
/>

<ConfirmDialog
	bind:open={trashAskOpen}
	title="Empty the cloud trash?"
	body="This frees {byteSize(
		storage?.trash ?? 0
	)} now. A deleted note you restore later may be missing its images or files."
	action="Empty trash"
	danger
	onConfirm={emptyTrash}
/>

<SourceRemoval
	bind:this={removal}
	onDone={loadSources}
	onError={(message) => {
		sourceError = message;
		void loadSources();
	}}
/>

<ConfirmDialog
	bind:open={askOpen}
	title={ask?.title ?? ''}
	body={ask?.body ?? ''}
	action={ask?.action ?? ''}
	danger={ask?.danger}
	other={ask?.other}
	onOther={() => runAsk(ask?.runOther)}
	onConfirm={() => runAsk()}
/>

<ProfileDialog
	bind:open={nameOpen}
	seed={account?.id ?? ''}
	name={nameSaved}
	email={account?.email ?? ''}
	plan={status && !status.confirmed ? 'Email not confirmed' : planLabel}
	onSave={saveName}
	describe={describeAuth}
/>

<ChangePasswordDialog
	bind:open={passwordOpen}
	minLength={PASSWORD_MIN}
	onSave={savePassword}
	describe={describeAuth}
/>

<DeleteAccountDialog
	bind:open={deleteOpen}
	email={account?.email ?? ''}
	onRequest={requestAccountDeletion}
	onDelete={deleteWithCode}
	describe={describeAuth}
/>

<SourceDialog
	bind:open={dialogOpen}
	mode={dialogMode}
	source={dialogSource}
	missing={!!dialogSource && session.missingSources.has(dialogSource.id)}
	onSaved={loadSources}
/>

<style>
	.settings-page {
		position: relative;
		display: flex;
		flex-direction: column;
		height: 100%;
		font-family: var(--font-ui);
		color: var(--color-text-primary);
	}

	/* ── Top bar ── */
	.settings-top {
		flex-shrink: 0;
		width: 100%;
		max-width: var(--view-max-width, 1000px);
		margin: 0 auto;
		padding: 47px 24px 0;
	}

	.bar {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 0 24px 16px 14px;
	}

	.section-tabs {
		display: flex;
		align-items: center;
		gap: 2px;
		min-width: 0;
	}

	.section-tab,
	.section-select {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		height: 32px;
		padding: 0 11px 0 10px;
		flex-shrink: 0;
		border: none;
		border-radius: 8px;
		background: transparent;
		color: var(--color-ui-muted);
		font-family: var(--font-ui);
		font-size: 13px;
		font-weight: 500;
		white-space: nowrap;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.section-tab:hover {
		background: var(--chip-bg);
		color: var(--color-text-secondary);
	}

	.section-tab.active,
	.section-select {
		background: var(--chip-bg);
		color: var(--color-text-primary);
	}

	.section-select:hover {
		background: var(--chip-bg-hover);
	}

	.section-select :global(svg:last-child) {
		color: var(--color-ui-muted);
	}

	.section-select {
		display: none;
	}

	.bar.narrow .section-tabs {
		display: none;
	}

	.bar.narrow .section-select {
		display: inline-flex;
	}

	.search-chip {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		height: 32px;
		margin-left: auto;
		padding: 0 13px;
		flex: 0 1 260px;
		min-width: 120px;
		background: var(--chip-bg);
		border-radius: 999px;
		color: var(--color-ui-muted);
		font-size: 13px;
		cursor: text;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.search-chip:hover,
	.search-chip:focus-within,
	.search-chip:has(.search-input:not(:placeholder-shown)) {
		background: var(--chip-bg-hover);
		color: var(--color-text-secondary);
	}

	.search-input {
		flex: 1;
		min-width: 0;
		padding: 0;
		border: 0;
		outline: none;
		background: transparent;
		font: inherit;
		color: var(--color-text-primary);
	}

	.search-input::placeholder {
		color: var(--color-ui-muted);
	}

	.search-clear {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 16px;
		height: 16px;
		padding: 0;
		border: none;
		border-radius: 50%;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.search-clear:hover {
		color: var(--color-text-primary);
		background: var(--chip-bg-hover);
	}

	/* ── Body ── */
	.settings-body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		scrollbar-width: none;
	}

	.settings-body::-webkit-scrollbar {
		display: none;
	}

	.settings-inner {
		max-width: var(--view-max-width, 1000px);
		margin: 0 auto;
		padding: 6px 48px 72px;
	}

	.settings-page.solo .settings-inner {
		padding-top: 47px;
	}

	.group {
		margin-top: 22px;
	}

	.group:first-child {
		margin-top: 4px;
	}

	.group-head {
		display: flex;
		align-items: center;
		gap: 4px;
		height: 28px;
		margin-bottom: 2px;
	}

	.group-label {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--color-ui-muted);
	}

	.rule {
		flex: 1;
		height: 1px;
		margin: 0 14px 0 10px;
		background: var(--chip-divider);
	}

	.rule:last-child {
		margin-right: 0;
	}

	.empty {
		padding: 12px 0;
		font-size: 13px;
		color: var(--color-ui-muted);
	}

	/* ── Rows ── */
	.row {
		display: flex;
		align-items: center;
		gap: 16px;
		min-height: 44px;
		margin: 0 -10px;
		padding: 7px 10px;
		border-radius: 8px;
		transition: background-color 80ms ease;
	}

	.row:hover {
		background: var(--row-hover-bg, rgba(127, 127, 127, 0.06));
	}

	.row-info {
		display: flex;
		flex-direction: column;
		gap: 2px;
		flex: 1;
		min-width: 0;
	}

	.row-label {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 18px;
		font-size: 13px;
		font-weight: 500;
		color: var(--color-text-primary);
	}

	.row-label :global(svg) {
		color: var(--color-ui-muted);
	}

	.row-desc {
		font-size: 12px;
		line-height: 1.4;
		color: var(--color-ui-muted);
	}

	.row-desc.conflict {
		color: var(--error-fg);
	}

	.row-reset {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 18px;
		height: 18px;
		padding: 0;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: var(--color-ui-muted);
		opacity: 0;
		cursor: pointer;
		transition: opacity 80ms ease;
	}

	.row:hover .row-reset {
		opacity: 1;
	}

	.row-reset:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.row-control {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 8px;
		flex-shrink: 0;
	}

	/* ── Controls ── */
	.chip-select,
	.chip-btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		height: 28px;
		padding: 0 10px;
		border: 0;
		border-radius: 6px;
		background: var(--chip-bg);
		font-family: var(--font-ui);
		font-size: 12px;
		font-weight: 500;
		line-height: 1;
		color: var(--color-text-primary);
		white-space: nowrap;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease,
			opacity 120ms ease;
	}

	.chip-select {
		gap: 4px;
		min-width: 110px;
		padding-right: 7px;
	}

	.chip-select-value {
		flex: 1;
		min-width: 0;
		line-height: 1.35;
		overflow: hidden;
		text-overflow: ellipsis;
		text-align: left;
	}

	.chip-select :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.chip-select:hover,
	.chip-btn:hover:not(:disabled) {
		background: var(--chip-bg-hover);
	}

	.chip-btn:disabled {
		opacity: 0.5;
		cursor: default;
	}

	.chip-btn :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.chip-btn.quiet {
		background: transparent;
		color: var(--color-ui-muted);
	}

	.chip-btn.quiet:hover:not(:disabled) {
		background: var(--chip-bg);
		color: var(--color-text-primary);
	}

	.chip-btn.primary,
	.chip-btn.primary :global(svg) {
		background: var(--color-accent);
		color: var(--color-accent-contrast);
	}

	.chip-btn.primary:hover:not(:disabled) {
		background: var(--color-accent);
		opacity: 0.9;
	}

	.chip-btn.danger {
		background: var(--error-bg);
		color: var(--error-fg);
	}

	.chip-btn.danger:hover:not(:disabled) {
		background: var(--error-bg);
		opacity: 0.85;
	}

	.chip-btn.remove {
		margin-right: auto;
		color: var(--error-fg);
	}

	.chip-btn.remove:hover:not(:disabled) {
		background: var(--error-bg);
		color: var(--error-fg);
	}

	.chip-input {
		position: relative;
		display: inline-flex;
		align-items: center;
		height: 28px;
		width: 88px;
		border-radius: 6px;
		background: var(--chip-bg);
		transition: background-color 120ms ease;
	}

	.chip-input:hover,
	.chip-input:focus-within {
		background: var(--chip-bg-hover);
	}

	.chip-input input {
		width: 100%;
		height: 100%;
		padding: 0 10px;
		border: 0;
		outline: none;
		background: transparent;
		font-family: var(--font-ui);
		font-size: 12px;
		font-weight: 500;
		color: var(--color-text-primary);
	}

	.chip-input.has-unit input {
		padding-right: 34px;
	}

	.unit {
		position: absolute;
		right: 10px;
		font-size: 11px;
		color: var(--color-ui-muted);
		pointer-events: none;
	}

	.icon-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		padding: 0;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.icon-btn:hover {
		background: var(--chip-bg);
		color: var(--color-text-primary);
	}

	.text-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 0;
		border: none;
		background: none;
		font-family: var(--font-ui);
		font-size: 12px;
		font-weight: 500;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.text-btn:hover {
		color: var(--color-text-primary);
		text-decoration: underline;
	}

	.mono {
		max-width: 260px;
		font-family: var(--font-mono);
		font-size: 12px;
		color: var(--color-text-secondary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.progress {
		display: block;
		width: 180px;
		height: 3px;
		margin-top: 6px;
		border-radius: 2px;
		background: var(--chip-divider);
		overflow: hidden;
	}

	.progress-bar {
		display: block;
		height: 100%;
		background: var(--color-accent);
		transition: width 120ms linear;
	}

	.foot {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 36px;
	}

	.foot-text {
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.art {
		margin: 0;
		font-family: var(--font-mono);
		font-size: clamp(7px, min(1.8vw, 2vh), 13px);
		line-height: 1.15;
		text-align: left;
		color: var(--color-ui-muted);
		user-select: none;
	}

	/* ── Storage ── */
	/* ── Account ── */
	.settings-page.headed .settings-inner {
		box-sizing: border-box;
		width: var(--page-width);
		max-width: none;
		padding: 34px 0 72px;
	}

	.who {
		flex-shrink: 0;
		box-sizing: border-box;
		height: 55px;
		border-bottom: 1px solid var(--color-bg);
	}

	.who-inner,
	.who-inline {
		display: flex;
		align-items: center;
		gap: 9px;
		min-width: 0;
	}

	.who-inner {
		width: var(--page-width);
		height: 100%;
		margin: 0 auto;
	}

	.who-inline {
		margin: 14px 0 28px;
	}

	.who-name {
		font-size: 15px;
		font-weight: 600;
		white-space: nowrap;
	}

	.who-email {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 13px;
		color: var(--color-ui-muted);
	}

	.account {
		display: grid;
		grid-template-columns: minmax(0, 1fr) clamp(240px, 32%, 320px);
		gap: 44px;
	}

	.account-main,
	.account-side {
		min-width: 0;
	}

	.account-side {
		display: flex;
		flex-direction: column;
		gap: 30px;
	}

	.label {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin: 0 0 6px;
		font-size: 12px;
		font-weight: 400;
		line-height: 18px;
		color: var(--color-ui-muted);
	}

	.account-main .label {
		margin-top: 34px;
	}

	.line {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		min-height: 34px;
		font-size: 14px;
		color: var(--color-text-secondary);
	}

	.line > :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.line-name,
	.line-place {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.line-name {
		flex-shrink: 1;
		color: var(--color-text-primary);
	}

	.line-place {
		flex-shrink: 3;
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.line-text {
		min-width: 0;
	}

	.line-error {
		margin: 0;
		font-size: 13px;
		color: var(--error-fg);
	}

	.aside {
		flex-shrink: 0;
		margin-left: auto;
		font-size: 12px;
		color: var(--color-ui-muted);
		white-space: nowrap;
	}

	.icon-btn.end {
		flex-shrink: 0;
		margin: 0 -7px 0 auto;
	}

	.line.act {
		padding: 0;
		border: 0;
		background: none;
		font-family: var(--font-ui);
		text-align: left;
		cursor: pointer;
	}

	.line.act:hover:not(:disabled),
	.line.act:hover:not(:disabled) > :global(svg) {
		color: var(--color-text-primary);
	}

	.line.act.danger:hover,
	.line.act.danger:hover > :global(svg) {
		color: var(--error-fg);
	}

	.line.act:disabled {
		opacity: 0.5;
		cursor: default;
	}

	.fine {
		margin: 2px 0 0;
		font-size: 12px;
		line-height: 17px;
		color: var(--color-ui-muted);
	}

	.pill-btn {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		flex-shrink: 0;
		height: 30px;
		margin-left: auto;
		padding: 0 13px;
		border: 0;
		border-radius: 999px;
		background: var(--chip-bg);
		font-family: var(--font-ui);
		font-size: 13px;
		color: var(--color-text-primary);
		cursor: pointer;
		transition: background-color 120ms ease;
	}

	.pill-btn:hover {
		background: var(--chip-bg-hover);
	}

	.usage-line {
		display: flex;
		align-items: baseline;
		gap: 9px;
	}

	.usage-used {
		font-size: 30px;
		font-weight: 500;
		line-height: 36px;
		letter-spacing: -0.01em;
	}

	.usage-of {
		font-size: 15px;
		color: var(--color-text-secondary);
	}

	.usage-plan {
		margin-left: auto;
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.usage-bar {
		display: flex;
		gap: 2px;
		height: 8px;
		margin: 8px 0 10px;
		border-radius: 4px;
		background: var(--chip-divider);
		overflow: hidden;
	}

	.usage-part {
		min-width: 2px;
		background: var(--color-accent);
	}

	.usage-part.trash,
	.key-dot.trash {
		background: var(--color-ui-muted);
	}

	.usage-key {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0 32px;
		margin-bottom: 8px;
	}

	.key {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
		font-size: 13px;
		line-height: 23px;
	}

	.key-dot {
		flex-shrink: 0;
		width: 8px;
		height: 8px;
		border-radius: 2px;
		background: var(--color-accent);
	}

	.key-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lead-title {
		margin: 0 0 4px;
		font-size: 20px;
		font-weight: 500;
		line-height: 28px;
	}

	.lead-text {
		margin: 0 0 18px;
		font-size: 14px;
		line-height: 1.5;
		color: var(--color-text-secondary);
	}

	.resend {
		margin-top: 14px;
	}

	/* ── Signed out ── */
	.welcome {
		display: flex;
		flex-direction: column;
		align-items: center;
		padding-top: clamp(16px, 9vh, 110px);
		text-align: center;
	}

	.welcome-title {
		margin: 26px 0 4px;
		font-size: 20px;
		font-weight: 500;
		line-height: 28px;
	}

	.welcome-lead {
		margin: 0;
		font-size: 14px;
		line-height: 1.5;
		color: var(--color-text-secondary);
	}

	.auth {
		display: flex;
		flex-direction: column;
		gap: 8px;
		width: 472px;
		max-width: 100%;
		margin-top: 26px;
	}

	.auth-line {
		display: flex;
		gap: 8px;
	}

	.auth-input {
		flex: 1;
		min-width: 0;
		height: 44px;
		padding: 0 20px;
		border: 0;
		outline: none;
		border-radius: 22px;
		background: var(--chip-bg);
		font-family: var(--font-ui);
		font-size: 15px;
		color: var(--color-text-primary);
		transition: background-color 120ms ease;
	}

	.auth-input:is(:hover, :focus) {
		background: var(--chip-bg-hover);
	}

	.auth-input::placeholder {
		color: var(--color-ui-muted);
	}

	.auth-input.code {
		font-family: var(--font-mono);
		letter-spacing: 0.14em;
	}

	.go {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 44px;
		height: 44px;
		padding: 0;
		border: 0;
		border-radius: 50%;
		background: var(--color-accent);
		color: var(--color-accent-contrast);
		cursor: pointer;
		transition: opacity 120ms ease;
	}

	.go:disabled {
		opacity: 0.45;
		cursor: default;
	}

	.auth-msg {
		margin: 6px 0 0;
		font-size: 13px;
		line-height: 1.4;
		color: var(--color-ui-muted);
	}

	.auth-msg.error {
		color: var(--error-fg);
	}

	.auth-actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 10px 18px;
		margin-top: 10px;
	}

	:global(:where([data-narrow~='860'])) .account {
		grid-template-columns: minmax(0, 1fr);
		gap: 34px;
	}

	/* ── Accent ── */
	.accent-row {
		display: flex;
		align-items: center;
		gap: 7px;
	}

	.accent-swatch {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 18px;
		height: 18px;
		padding: 0;
		border: none;
		border-radius: 50%;
		cursor: pointer;
	}

	.default-swatch {
		background: var(--color-accent-default);
	}

	.default-swatch::after {
		content: '';
		position: absolute;
		top: 50%;
		left: 50%;
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--color-bg);
		transform: translate(-50%, -50%);
	}

	.accent-swatch.active {
		outline: 2px solid var(--color-ui-muted);
		outline-offset: 2px;
	}

	.accent-swatch.custom {
		background: var(--chip-bg);
		color: var(--color-ui-muted);
	}

	.accent-swatch.custom:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.accent-swatch.custom input {
		position: absolute;
		inset: 0;
		opacity: 0;
		cursor: pointer;
	}

	.accent-swatch.custom :global(svg) {
		pointer-events: none;
	}

	/* ── Sources ── */
	.settings-page.sourced {
		--page-width: var(--row-width);
	}

	.overall {
		margin: 0 -14px 18px;
		padding: 14px;
		border-radius: 10px;
		background: var(--chip-bg);
	}

	.overall-head {
		display: flex;
		align-items: center;
		gap: 14px;
	}

	.cat {
		flex-shrink: 0;
		margin: -3px 4px -3px 0;
		font-family: var(--font-mono);
		font-size: 11px;
		line-height: 12px;
		color: var(--color-ui-muted);
		user-select: none;
	}

	.shelf {
		display: flex;
		gap: 4px;
		margin-top: 14px;
	}

	.book {
		position: relative;
		flex: 1 1 0;
		min-width: 8px;
		height: 22px;
		padding: 0;
		border: 0;
		border-radius: 6px;
		overflow: hidden;
		background: rgb(var(--color-text-primary-rgb) / 0.15);
		font-family: var(--font-ui);
		font-size: 11.5px;
		font-weight: 500;
		line-height: 22px;
		text-align: left;
		color: var(--color-text-secondary);
		cursor: pointer;
		transition: filter 120ms ease;
	}

	.book.synced {
		background: rgb(var(--color-accent-rgb) / var(--shade));
		color: var(--color-text-primary);
	}

	.book:hover {
		filter: brightness(1.12);
	}

	.book-name {
		display: block;
		padding: 0 9px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.book.slim .book-name {
		visibility: hidden;
	}

	.book-stuck {
		position: absolute;
		inset: 0 0 0 auto;
		min-width: 6px;
		background: var(--error-fg);
	}

	.shelf.busy .book.synced {
		animation: shelf-pulse 1.6s ease-in-out infinite;
	}

	@keyframes shelf-pulse {
		50% {
			opacity: 0.55;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.shelf.busy .book.synced {
			animation: none;
		}
	}

	.overall-head > :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.overall.warn .overall-head > :global(svg) {
		color: var(--error-fg);
	}

	.overall-title {
		font-size: 15px;
		line-height: 21px;
	}

	.overall .pill-btn {
		background: var(--chip-bg-hover);
	}

	.place {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 0 -14px 4px;
		padding-right: 8px;
		border-radius: 10px;
		transition: background-color 120ms ease;
	}

	.place:hover:not(.away) {
		background: var(--chip-bg);
	}

	.place-open {
		display: flex;
		align-items: center;
		gap: 14px;
		flex: 1;
		min-width: 0;
		min-height: 60px;
		padding: 0 6px 0 14px;
		border: 0;
		background: none;
		font-family: var(--font-ui);
		color: var(--color-text-primary);
		text-align: left;
	}

	button.place-open {
		cursor: pointer;
	}

	.place-open > :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.label.cloud-label {
		margin: 26px 0 8px;
	}

	.cloud-failed {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
	}

	:is(.who-inner, .who-inline) .search-chip {
		height: 30px;
		flex-basis: 190px;
	}

	:is(.who-inner, .who-inline) .search-chip + .pill-btn {
		margin-left: 0;
	}

	.place-text {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
	}

	.place-name,
	.place-path {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.place-name {
		font-size: 15px;
		line-height: 21px;
	}

	.place-path {
		font-size: 12px;
		line-height: 17px;
		color: var(--color-ui-muted);
	}

	.place-title {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}

	.home-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex-shrink: 0;
		height: 18px;
		padding: 0 8px 0 6px;
		border-radius: 999px;
		background: var(--accent-a14);
		font-size: 11px;
		font-weight: 500;
		color: var(--color-accent);
	}

	.place.missing :is(.place-name, .count) {
		opacity: 0.5;
	}

	.place .pill-btn {
		margin-left: 0;
	}

	.place .pill-btn.stuck {
		background: var(--error-bg);
		color: var(--error-fg);
	}

	.stuck-head {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-bottom: 12px;
	}

	.stuck-head .icon-btn {
		margin-left: -7px;
	}

	.count {
		font-size: 12px;
		color: var(--color-ui-muted);
		white-space: nowrap;
	}

	.source-error {
		margin: 4px 0 8px;
		padding: 8px 12px;
		border-radius: 6px;
		background: var(--error-bg);
		color: var(--error-fg);
		font-size: 12px;
	}

	/* ── Shortcuts ── */
	.row.shortcut {
		min-height: 40px;
	}

	.row.listening {
		background: var(--chip-bg);
	}

	.keys {
		gap: 6px;
	}

	.combo {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		padding: 0;
		border: none;
		background: transparent;
		font: inherit;
		cursor: pointer;
	}

	.keycap {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 22px;
		height: 22px;
		padding: 0 6px;
		border-radius: 5px;
		background: var(--chip-bg);
		box-shadow: inset 0 -1.5px 0 var(--chip-divider);
		font-family: var(--font-ui);
		font-size: 11px;
		font-weight: 500;
		color: var(--color-text-secondary);
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.combo:hover .keycap {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.key-plus {
		font-size: 11px;
		color: var(--color-ui-muted);
	}

	.key-sep {
		flex-shrink: 0;
		width: 1px;
		height: 14px;
		margin: 0 4px;
		border-radius: 999px;
		background: var(--color-border);
	}

	.add-bind {
		height: 22px;
		padding: 0 7px 0 5px;
		font-size: 11px;
		opacity: 0;
	}

	.row.shortcut:hover .add-bind {
		opacity: 1;
	}

	.capture {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		min-width: 110px;
		height: 28px;
		padding: 0 10px;
		border-radius: 6px;
		background: var(--accent-a14);
		font-size: 12px;
		color: var(--color-accent);
	}

	.capture.empty {
		justify-content: center;
	}

	.capture .keycap {
		background: var(--color-bg);
		color: var(--color-text-primary);
	}

	.accent-swatch:focus-visible {
		box-shadow:
			0 0 0 2px var(--color-surface),
			0 0 0 3.5px var(--focus-ring);
	}
</style>
