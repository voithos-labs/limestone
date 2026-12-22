<script lang="ts">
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
	import { openPath } from '@tauri-apps/plugin-opener';
	import SourceDialog from '../dialogs/SourceDialog.svelte';
	import SourceRemoval from '../dialogs/SourceRemoval.svelte';
	import SourceMenu from '../dialogs/SourceMenu.svelte';
	import ChangePasswordDialog from '../dialogs/ChangePasswordDialog.svelte';
	import ConfirmDialog from '../dialogs/ConfirmDialog.svelte';
	import DeleteAccountDialog from '../dialogs/DeleteAccountDialog.svelte';
	import Toggle from '../ui/Toggle.svelte';
	import SyncDetails, { type SyncWarning } from '../ui/SyncDetails.svelte';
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
		Monitor,
		Send,
		Cloud,
		HardDrive,
		Trash2,
		FolderOpen,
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
	const railed = $derived(settings.get<boolean>('appearance.sidebar') ?? false);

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
	let adding: string | null = $state(null);
	const offDevice = $derived(cloudSources.filter((c) => !sources.some((s) => s.id === c.id)));

	async function loadCloudSources() {
		cloudSources = cloudStatus.signedIn ? await listCloudSources().catch(() => []) : [];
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
			sourceError = describeError(e, "The default source couldn't be changed.");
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
	}

	let ask: SourceAsk | null = $state(null);
	let askOpen = $state(false);

	function askSource(next: SourceAsk) {
		sourceError = '';
		ask = next;
		askOpen = true;
	}

	async function runAsk() {
		const current = ask;
		if (!current) return;
		try {
			await current.run();
		} catch (e) {
			const fallback = current.danger
				? "That source couldn't be deleted. Check your connection and try again."
				: "That source couldn't be removed.";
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

	let srcMenuOpen = $state(false);
	let srcMenuAnchor: HTMLElement | null = $state(null);
	let menuSource: Source | null = $state(null);

	function openSourceMenu(s: Source, e: MouseEvent) {
		menuSource = s;
		srcMenuAnchor = e.currentTarget as HTMLElement;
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

	const storageShare = $derived(
		status && status.storage.limit > 0 ? Math.min(1, status.storage.used / status.storage.limit) : 0
	);

	const storagePercent = $derived(
		storageShare > 0 && storageShare < 0.01 ? '<1%' : `${Math.round(storageShare * 100)}%`
	);

	let storageOpen = $state(false);
	let storage: StorageOverview | null = $state(null);
	let storageError = $state('');
	let allFiles = $state(false);
	let trashAskOpen = $state(false);
	const FILES_SHOWN = 6;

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

	function openStorage() {
		storageOpen = true;
		allFiles = false;
		void loadStorage();
	}

	async function emptyTrash() {
		try {
			await clearStorageTrash();
		} catch (e) {
			storageError = describeAuth(e);
		}
		await loadStorage();
		void loadStatus();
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
			sourceError = describeError(
				e,
				syncing ? "Sync couldn't be turned off." : "Sync couldn't be turned on."
			);
		}
		await loadSources();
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
		storageOpen = false;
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
	}

	// ── App-styled dropdowns (native <select> option lists can't match our menus) ─
	let themeMenuOpen = $state(false);
	let themeAnchor: HTMLElement | null = $state(null);
	const themeItems = $derived<MenuEntry[]>(
		themes.filter((t) => t.type === themeType).map((t) => ({ value: t.key, label: t.name }))
	);

	let selectMenuOpen = $state(false);
	let selectAnchor: HTMLElement | null = $state(null);
	let openSelectDef: SettingDef | null = $state(null);

	const openSelectItems = $derived.by((): MenuEntry[] => {
		const def = openSelectDef;
		if (!def) return [];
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
					<span class="chip-select-value">
						{showCustom
							? 'Custom'
							: ((def.options ?? []).find((o) => o.value === value)?.label ?? String(value))}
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

{#snippet addSourceButton()}
	<button class="chip-btn" type="button" onclick={addSource}>
		<FolderPlus size={13} strokeWidth={1.75} />
		<span>Add source</span>
	</button>
{/snippet}

<svelte:window
	onkeydowncapture={onCaptureKey}
	onfocus={() => activeSection === ACCOUNT && statusError && void loadStatus()}
/>

<div class="settings-page" class:solo={!!page}>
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

			<label class="search-chip">
				<Search size={14} strokeWidth={1.75} />
				<input
					class="search-input"
					type="text"
					placeholder="Search settings"
					bind:value={searchQuery}
					onkeydown={(e) => {
						if (e.key !== 'Escape') return;
						if (searchQuery) searchQuery = '';
						else e.currentTarget.blur();
					}}
				/>
				{#if searchQuery}
					<button
						class="search-clear"
						type="button"
						aria-label="Clear search"
						onclick={() => (searchQuery = '')}
					>
						<X size={12} strokeWidth={2} />
					</button>
				{/if}
			</label>
		</div>
	</div>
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
			{:else if activeSection === SOURCES && stuckSource}
				<section class="group">
					<div class="sub-head">
						<button
							class="icon-btn"
							type="button"
							title="Back to sources"
							onclick={() => (stuckSource = null)}
						>
							<ArrowLeft size={14} strokeWidth={1.75} />
						</button>
						<span class="sub-title">Not synced in {sourceName(stuckSource)}</span>
					</div>
					{#if sourceError}
						<p class="source-error">{sourceError}</p>
					{/if}
					<p class="sub-note">
						These notes are safe on this device. They are not on your other devices yet.
					</p>
					{#snippet retryButton()}
						<button class="chip-btn" type="button" disabled={stuckBusy} onclick={retryStuck}>
							<RotateCw size={13} strokeWidth={2} />
							{stuckBusy ? 'Trying…' : 'Try again'}
						</button>
					{/snippet}
					{@render groupHead(
						stuckNotes.length === 1 ? '1 note' : `${stuckNotes.length} notes`,
						undefined,
						retryButton
					)}
					{#each stuckNotes as n (n.id)}
						<div class="row source">
							<span class="source-icon"><FileText size={14} strokeWidth={1.75} /></span>
							<div class="row-info">
								<span class="row-label">
									<span class="file-name" title={n.rel_path}>{n.title}</span>
								</span>
								<span class="row-desc">{STUCK[n.why]}</span>
							</div>
							<div class="row-control">
								<button class="chip-btn" type="button" onclick={() => openStuckNote(n.id, n.title)}>
									Open
								</button>
							</div>
						</div>
					{:else}
						<p class="empty">Everything in this source is synced</p>
					{/each}
				</section>
			{:else if activeSection === SOURCES}
				<section class="group">
					{@render groupHead('Sources', undefined, addSourceButton)}
					{#if sourceError}
						<p class="source-error">{sourceError}</p>
					{/if}
					{#each sources as s (s.id)}
						<div class="row source" class:unavailable={session.missingSources.has(s.id)}>
							<span class="source-icon"><FolderInput size={14} strokeWidth={1.75} /></span>
							<div class="row-info">
								<span class="row-label">
									{sourceName(s)}
									{#if s.id === defaultSourceId}
										<span class="default-pill">Default</span>
									{/if}
								</span>
								{#if internal(s)}
									<span class="place-pill" title={s.path}>
										<HardDrive size={11} strokeWidth={1.75} />
										Stored in Limestone
									</span>
								{:else}
									<span class="row-desc path" title={s.path}>{s.path}</span>
								{/if}
							</div>
							<div class="row-control">
								{#if stuckCount(s.id)}
									<button class="chip-btn" type="button" onclick={() => openStuck(s)}>
										{stuckCount(s.id)} not synced
									</button>
								{/if}
								<SyncDetails sourceId={s.id} warnings={sourceWarnings(s)}>
									<span class="count">
										{#if sourceCounts[s.id] === undefined}
											…
										{:else}
											{sourceCounts[s.id]} {sourceCounts[s.id] === 1 ? 'doc' : 'docs'}
										{/if}
									</span>
								</SyncDetails>
								<button
									class="icon-btn"
									type="button"
									title="More"
									onclick={(e) => openSourceMenu(s, e)}
								>
									<EllipsisVertical size={14} strokeWidth={1.75} />
								</button>
							</div>
						</div>
					{:else}
						<p class="empty">No sources yet</p>
					{/each}
				</section>
				{#if cloudStatus.signedIn}
					<section class="group">
						{@render groupHead('Cloud sources')}
						{#each offDevice as c (c.id)}
							<div class="row source">
								<span class="source-icon"><Cloud size={14} strokeWidth={1.75} /></span>
								<div class="row-info">
									<span class="row-label">{c.title || 'Untitled'}</span>
									<span class="row-desc">Not on this device</span>
								</div>
								<div class="row-control">
									<button
										class="chip-btn"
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
										<EllipsisVertical size={14} strokeWidth={1.75} />
									</button>
								</div>
							</div>
						{:else}
							<p class="empty">Every cloud source is on this device</p>
						{/each}
					</section>
				{/if}
				{#if sourcesCategory}
					<section class="group">
						{@render groupHead('Behavior')}
						{#each sourcesCategory.settings as def (def.key)}
							{@render settingItem(def)}
						{/each}
					</section>
				{/if}
			{:else if activeSection === ACCOUNT}
				{#if accountLoaded && !account}
					<section class="group">
						<div class="tiles">
							<div class="tile perks">
								<pre class="art" aria-hidden="true">{SYNC_ART}</pre>
								<div class="perk-text">
									<span class="perk-title">Turn on Sync!</span>
									<!-- <span class="perk-desc">Your notes, projects, etc., but everywhere!</span> -->
								</div>
							</div>
							<div class="tile sign">
								<p class="account-lead">
									{#if authMode === 'code-request'}
										Enter your email to sign in <u>or</u> create an account.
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
									{#if codeStep}
										<label class="field">
											<span>Code</span>
											<input
												class="code"
												type="text"
												inputmode="numeric"
												autocomplete="one-time-code"
												placeholder="000000"
												value={authCode}
												oninput={(e) => onCodeInput(e, false)}
											/>
										</label>
									{:else}
										<label class="field">
											<input
												type="email"
												autocomplete="username"
												placeholder="Email"
												aria-label="Email"
												bind:value={authEmail}
											/>
										</label>
									{/if}
									{#if authMode === 'sign-in' || authMode === 'sign-up' || authMode === 'reset-code'}
										<label class="field">
											<span>{authMode === 'reset-code' ? 'New password' : 'Password'}</span>
											<input
												type="password"
												autocomplete={authMode === 'sign-in' ? 'current-password' : 'new-password'}
												bind:value={authPassword}
											/>
											{#if authMode !== 'sign-in'}
												<span class="field-hint">At least {PASSWORD_MIN} characters.</span>
											{/if}
										</label>
									{/if}
									{#if authError}
										<p class="auth-msg error">{authError}</p>
									{:else if authNotice}
										<p class="auth-msg">{authNotice}</p>
									{/if}
									<div class="auth-actions">
										<button
											class="chip-btn primary"
											type="submit"
											disabled={authBusy || !authReady}
										>
											{#if authMode === 'sign-in'}
												Sign in
											{:else if authMode === 'sign-up'}
												Create account
											{:else if authMode === 'reset-request' || authMode === 'code-request'}
												<Send size={13} strokeWidth={2.25} />
												Send code
											{:else if authMode === 'code-enter'}
												Sign in
											{:else}
												Set password and sign in
											{/if}
										</button>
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
											<button
												class="text-btn end"
												type="button"
												onclick={() => setAuthMode('sign-in')}
											>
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
						</div>
					</section>
				{:else if account && storageOpen}
					<section class="group">
						<div class="sub-head">
							<button
								class="icon-btn"
								type="button"
								title="Back to account"
								onclick={() => (storageOpen = false)}
							>
								<ArrowLeft size={14} strokeWidth={1.75} />
							</button>
							<span class="sub-title">Storage</span>
						</div>
						{#if storageError}
							<p class="source-error">{storageError}</p>
						{/if}
						{#if storage}
							<div class="usage">
								<div class="usage-line">
									<span class="usage-used">{byteSize(storage.used)}</span>
									<span class="usage-of">
										of {byteSize(storage.limit)} used{storage.plan
											? ` on the ${storage.plan.name} plan`
											: ''}
									</span>
									<span class="usage-free">
										{byteSize(Math.max(0, storage.limit - storage.used))} free
									</span>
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
											<span class="key-icon" class:trash={part.trash} style:opacity={part.shade}>
												{#if part.trash}
													<Trash2 size={11} strokeWidth={2} />
												{:else}
													<FolderInput size={11} strokeWidth={2} />
												{/if}
											</span>
											{part.title}
											<span class="key-size">{byteSize(part.bytes)}</span>
										</span>
									{/each}
								</div>
								<p class="row-desc">
									Attached files count toward storage. The text of your notes does not.
								</p>
							</div>
						{:else if !storageError}
							<p class="empty">Loading storage…</p>
						{/if}
					</section>
					{#if storage}
						<section class="group">
							{@render groupHead('Sources')}
							{#each storage.sources as x (x.id)}
								<div class="row source">
									<span class="source-icon"><Cloud size={14} strokeWidth={1.75} /></span>
									<div class="row-info">
										<span class="row-label">{x.title || 'Untitled'}</span>
										<span class="row-desc">
											{x.files}
											{x.files === 1 ? 'file' : 'files'}{x.trash > 0
												? `, ${byteSize(x.trash)} in trash`
												: ''}
										</span>
									</div>
									<div class="row-control">
										<span class="count">{byteSize(x.bytes)}</span>
										<span class="progress storage narrow">
											<span
												class="progress-bar"
												style:width="{storage.used > 0 ? (x.bytes / storage.used) * 100 : 0}%"
											></span>
										</span>
									</div>
								</div>
							{:else}
								<p class="empty">No cloud sources yet</p>
							{/each}
						</section>
						<section class="group">
							{#snippet showAll()}
								{#if storage && storage.largest.length > FILES_SHOWN}
									<button class="chip-btn" type="button" onclick={() => (allFiles = !allFiles)}>
										{allFiles ? 'Show fewer' : `Show all ${storage.largest.length}`}
									</button>
								{/if}
							{/snippet}
							{@render groupHead('Largest files', undefined, showAll)}
							{#each storageFiles as f (f.source_id + f.rel_path)}
								<div class="row source">
									<span class="source-icon"><Paperclip size={14} strokeWidth={1.75} /></span>
									<div class="row-info">
										<span class="row-label">
											<span class="file-name" title={f.rel_path}>{f.name}</span>
											{#if f.trashed}
												<span class="trash-pill">In trash</span>
											{/if}
										</span>
										<span class="row-desc path" title={f.place}>{f.place}</span>
									</div>
									<div class="row-control">
										<span class="count">{byteSize(f.size)}</span>
									</div>
								</div>
							{:else}
								<p class="empty">No attached files yet</p>
							{/each}
						</section>
						<section class="group">
							{@render groupHead('Trash')}
							<div class="row">
								<div class="row-info">
									<span class="row-label">Deleted files</span>
									<span class="row-desc">
										Files from deleted notes are kept for 30 days, then removed for good.
									</span>
								</div>
								<div class="row-control">
									<span class="count">{byteSize(storage.trash)}</span>
									<button
										class="chip-btn danger"
										type="button"
										disabled={storage.trash === 0}
										onclick={() => (trashAskOpen = true)}
									>
										Empty trash
									</button>
								</div>
							</div>
						</section>
					{/if}
				{:else if account}
					<section class="group">
						{@render groupHead('Account')}
						<div class="row">
							<Avatar seed={account.id} name={nameSaved || account.email} />
							<div class="row-info">
								<span class="row-label">{nameSaved || account.email}</span>
								{#if statusError}
									<span class="row-desc conflict">{statusError}</span>
								{:else if !status}
									<span class="row-desc">Checking account…</span>
								{:else}
									<span class="row-desc">
										{nameSaved ? `${account.email} · ` : ''}{status.confirmed
											? planLabel
											: 'Email not confirmed'}
									</span>
								{/if}
							</div>
							<div class="row-control">
								{#if statusError}
									<button class="chip-btn" type="button" onclick={loadStatus}>
										<RotateCw size={13} strokeWidth={2} />
										Retry
									</button>
								{/if}
								{#if status}
									<button
										class="chip-btn quiet"
										class:on-hover={!!nameSaved}
										type="button"
										onclick={() => (nameOpen = true)}
									>
										{nameSaved ? 'Edit name' : 'Add a name'}
									</button>
								{/if}
								<button class="chip-btn" type="button" disabled={authBusy} onclick={signOutAction}>
									Sign out
								</button>
							</div>
						</div>
						{#if status && !status.confirmed}
							<div class="row">
								<div class="row-info">
									<span class="row-label">Confirm your email</span>
									{#if authError}
										<span class="row-desc conflict">{authError}</span>
									{:else if authNotice}
										<span class="row-desc">{authNotice}</span>
									{:else}
										<span class="row-desc">
											Enter the 6-digit code sent to {account.email}. Syncing starts once it's
											confirmed.
										</span>
									{/if}
								</div>
								<div class="row-control">
									<button class="chip-btn quiet" type="button" onclick={resendCode}>
										Send a new code
									</button>
									<span class="chip-input code">
										<input
											type="text"
											inputmode="numeric"
											autocomplete="one-time-code"
											placeholder="000000"
											value={authCode}
											oninput={(e) => onCodeInput(e, true)}
											onkeydown={(e) => e.key === 'Enter' && submitCode()}
										/>
									</span>
									<button
										class="chip-btn primary"
										type="button"
										disabled={authBusy || authCode.length !== 6}
										onclick={submitCode}
									>
										Confirm
									</button>
								</div>
							</div>
						{:else if status}
							<button
								class="row row-btn"
								type="button"
								title="Manage storage"
								onclick={openStorage}
							>
								<span class="row-info">
									<span class="row-label">Storage</span>
									<span class="row-desc">
										{byteSize(status.storage.used)} of {byteSize(status.storage.limit)} used
									</span>
								</span>
								<span class="row-control">
									<span class="count">{storagePercent}</span>
									<span class="progress storage">
										<span class="progress-bar" style:width="{Math.round(storageShare * 100)}%"
										></span>
									</span>
								</span>
							</button>
						{/if}
					</section>

					{#if status}
						<section class="group">
							{@render groupHead('Security')}
							<div class="row">
								<div class="row-info">
									<span class="row-label">Password</span>
									{#if passwordDone}
										<span class="row-desc">
											Password changed. Your other devices were signed out.
										</span>
									{:else}
										<span class="row-desc">Changing it signs out your other devices.</span>
									{/if}
								</div>
								<div class="row-control">
									<button class="chip-btn" type="button" onclick={() => (passwordOpen = true)}>
										Change password
									</button>
								</div>
							</div>
						</section>

						{#if status.confirmed}
							<section class="group">
								{@render groupHead('Sync')}
								<div class="row">
									<div class="row-info">
										<span class="row-label">Sync settings</span>
										<span class="row-desc">
											Shortcuts and general preferences follow your account.<br />
											Mode, accent, text size, widths, window style and scale stay on this device.
										</span>
									</div>
									<div class="row-control">
										<Toggle
											bind:checked={
												() => settings.get<boolean>('sync.settings') ?? true,
												(v) => settings.set('sync.settings', v)
											}
										/>
									</div>
								</div>
							</section>
						{/if}

						{#snippet endOthersButton()}
							{#if sessions.length > 1}
								<button
									class="chip-btn"
									type="button"
									disabled={manageBusy}
									onclick={() => endSessions()}
								>
									Sign out everywhere else
								</button>
							{/if}
						{/snippet}

						<section class="group">
							{@render groupHead('Devices', undefined, endOthersButton)}
							{#if sessionsError}
								<p class="source-error">{sessionsError}</p>
							{/if}
							{#each sessions as s (s.id)}
								<div class="row">
									<span class="source-icon"><Monitor size={14} strokeWidth={1.75} /></span>
									<div class="row-info">
										<span class="row-label">
											{deviceName(s.agent)}
											{#if s.current}
												<span class="default-pill">This device</span>
											{/if}
										</span>
										<span class="row-desc">Signed in {dayLabel(s.createdAt)}</span>
									</div>
									<div class="row-control">
										{#if !s.current}
											<button
												class="chip-btn quiet on-hover"
												type="button"
												disabled={manageBusy}
												onclick={() => endSessions(s.id)}
											>
												Sign out
											</button>
										{/if}
									</div>
								</div>
							{/each}
						</section>

						<div class="foot">
							<button class="text-btn" type="button" onclick={() => (deleteOpen = true)}>
								Delete account
							</button>
						</div>
					{/if}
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
	onConfirm={runAsk}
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

	.row-btn {
		width: calc(100% + 20px);
		border: 0;
		background: none;
		font: inherit;
		color: var(--color-ui-muted);
		text-align: left;
		cursor: pointer;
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

	.chip-btn.on-hover {
		opacity: 0;
	}

	.row:hover .chip-btn.on-hover,
	.chip-btn.on-hover:focus-visible {
		opacity: 1;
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

	.tiles {
		display: grid;
		gap: 12px;
		margin-top: 4px;
	}

	.tile {
		min-width: 0;
		padding: 16px;
	}

	.tile.perks {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 14px;
		text-align: center;
	}

	.tile.sign {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
	}

	.tile.sign .account-lead {
		width: 300px;
		max-width: 100%;
		margin-top: 0;
	}

	.art {
		margin: 0;
		font-family: var(--font-mono);
		font-size: clamp(6px, min(1.6vw, 2vh), 11px);
		line-height: 1.15;
		text-align: left;
		color: var(--color-ui-muted);
		user-select: none;
	}

	.perk-text {
		display: flex;
		flex-direction: column;
		gap: 1px;
		min-width: 0;
	}

	.perk-title {
		font-size: 13px;
		font-weight: 500;
		color: var(--color-ui-muted);
		white-space: nowrap;
	}

	.perk-desc {
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.account-lead u {
		text-underline-offset: 2px;
	}

	.account-lead {
		max-width: 440px;
		margin: 4px 0 14px;
		font-size: 13px;
		line-height: 1.5;
		color: var(--color-text-secondary);
	}

	.auth {
		display: flex;
		flex-direction: column;
		gap: 10px;
		width: 300px;
		max-width: 100%;
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 11px;
		font-weight: 500;
		color: var(--color-ui-muted);
	}

	.field input {
		height: 32px;
		padding: 0 10px;
		border: 0;
		outline: none;
		border-radius: 6px;
		background: var(--chip-bg);
		font-family: var(--font-ui);
		font-size: 13px;
		color: var(--color-text-primary);
		transition: background-color 120ms ease;
	}

	.field input:hover,
	.field input:focus {
		background: var(--chip-bg-hover);
	}

	.field input::placeholder {
		color: var(--color-ui-muted);
		opacity: 0.6;
	}

	.field input.code,
	.chip-input.code input {
		font-family: var(--font-mono);
		letter-spacing: 0.14em;
	}

	.chip-input.code {
		width: 96px;
	}

	.chip-input.code input {
		text-align: center;
	}

	.field-hint {
		font-weight: 400;
	}

	.auth-msg {
		margin: 0;
		font-size: 12px;
		line-height: 1.4;
		color: var(--color-ui-muted);
	}

	.auth-msg.error {
		color: var(--error-fg);
	}

	.auth-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px 14px;
		margin-top: 4px;
	}

	.auth-actions > * {
		white-space: nowrap;
	}

	.auth-actions .end {
		margin-left: auto;
		padding-right: 8px;
	}

	.auth-actions .chip-btn {
		height: 32px;
		padding: 0 14px;
	}

	.progress.storage {
		margin-top: 0;
	}

	.progress.narrow {
		width: 90px;
	}

	/* ── Storage ── */
	.sub-head {
		display: flex;
		align-items: center;
		gap: 6px;
		margin: 0 -7px 10px;
	}

	.sub-note {
		margin: 0 0 14px;
		font-size: 12px;
		line-height: 1.4;
		color: var(--color-ui-muted);
	}

	.sub-title {
		font-size: 14px;
		font-weight: 600;
		color: var(--color-text-primary);
	}

	.usage {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 4px 0 2px;
	}

	.usage-line {
		display: flex;
		align-items: baseline;
		gap: 7px;
	}

	.usage-used {
		font-size: 22px;
		font-weight: 600;
		letter-spacing: -0.01em;
		color: var(--color-text-primary);
	}

	.usage-of,
	.usage-free {
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.usage-free {
		margin-left: auto;
	}

	.usage-bar {
		display: flex;
		gap: 2px;
		height: 8px;
		border-radius: 4px;
		background: var(--chip-divider);
		overflow: hidden;
	}

	.usage-part {
		min-width: 2px;
		background: var(--color-accent);
	}

	.usage-part.trash {
		background: var(--color-ui-muted);
	}

	.usage-key {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 14px;
	}

	.key {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--color-text-primary);
	}

	.key-icon {
		display: inline-flex;
		color: var(--color-accent);
	}

	.key-icon.trash {
		color: var(--color-ui-muted);
	}

	.key-size {
		color: var(--color-ui-muted);
	}

	.file-name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.trash-pill {
		flex-shrink: 0;
		padding: 1px 7px;
		border-radius: 999px;
		background: var(--chip-bg);
		color: var(--color-ui-muted);
		font-size: 11px;
		font-weight: 500;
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
	.source-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 28px;
		height: 28px;
		border-radius: 6px;
		background: var(--chip-bg);
		color: var(--color-ui-muted);
	}

	.default-pill {
		padding: 1px 7px;
		border-radius: 999px;
		background: var(--accent-a14);
		color: var(--color-accent);
		font-size: 11px;
		font-weight: 500;
		white-space: nowrap;
	}

	.place-pill {
		display: inline-flex;
		align-items: center;
		align-self: flex-start;
		gap: 5px;
		margin-top: 2px;
		padding: 1px 7px;
		border-radius: 6px;
		background: var(--chip-bg);
		color: var(--color-ui-muted);
		font-size: 11px;
		font-weight: 500;
		white-space: nowrap;
	}

	.row-desc.path {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.count {
		font-size: 12px;
		color: var(--color-ui-muted);
		white-space: nowrap;
	}

	:not(.row.source) + .row.source {
		margin-top: 8px;
	}

	.row.source:last-child {
		margin-bottom: 8px;
	}

	.row.source .icon-btn {
		opacity: 0;
	}

	.row.source:hover .icon-btn {
		opacity: 1;
	}

	.row.unavailable .source-icon,
	.row.unavailable .row-label,
	.row.unavailable .count {
		opacity: 0.45;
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
</style>
