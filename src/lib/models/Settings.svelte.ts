import { invoke } from '@tauri-apps/api/core';
import type { Component } from 'svelte';
import { hostWindowStyle } from '#lib/services/platform.js';

export type SettingValue =
	string | number | boolean | null | SettingValue[] | { [key: string]: SettingValue };

export interface Settings {
	[key: string]: SettingValue;
}

export type SettingType = 'boolean' | 'number' | 'string';
export type SettingControl = 'toggle' | 'stepper' | 'select';

export interface SettingOption {
	value: SettingValue;
	label: string;
}

export interface SettingDef {
	key: string;
	type: SettingType;
	control: SettingControl;
	label: string;
	icon?: Component;
	description?: string;
	group?: string;
	min?: number;
	max?: number;
	step?: number;
	unit?: string;
	options?: SettingOption[];
	allowCustom?: boolean;
	installedFonts?: boolean;
}

export interface SettingCategory {
	id: string;
	label: string;
	settings: SettingDef[];
}

const DOC_WIDTH_OPTIONS: SettingOption[] = [
	{ value: 1200, label: 'Very wide' },
	{ value: 1000, label: 'Wide' },
	{ value: 750, label: 'Standard' },
	{ value: 650, label: 'Thin' }
];

const WIDTH_OPTIONS: SettingOption[] = [
	{ value: 1600, label: 'Very wide' },
	{ value: 1200, label: 'Wide' },
	{ value: 1000, label: 'Standard' },
	{ value: 800, label: 'Thin' },
	{ value: 650, label: 'Very thin' }
];

export const SETTINGS_REGISTRY: SettingCategory[] = [
	{
		id: 'appearance',
		label: 'Appearance',
		settings: [
			{
				key: 'appearance.mode',
				type: 'string',
				control: 'select',
				group: 'Theme',
				label: 'Mode',
				description: 'Dark or light, or follow the system.',
				options: [
					{ value: 'system', label: 'System' },
					{ value: 'dark', label: 'Dark' },
					{ value: 'light', label: 'Light' }
				]
			},
			...(hostWindowStyle() !== 'linux'
				? [
						{
							key: 'appearance.mica',
							type: 'boolean',
							control: 'toggle',
							group: 'Theme',
							label:
								hostWindowStyle() === 'macos' ? 'Translucent Window (beta)' : 'Translucent Window',
							description:
								'Let the desktop show through the window background. Mica on Windows 11, vibrancy on macOS.'
						} satisfies SettingDef
					]
				: []),
			...(hostWindowStyle() === 'linux'
				? [
						{
							key: 'appearance.window_style',
							type: 'string',
							control: 'select',
							group: 'Tabs',
							label: 'Window Style',
							description:
								'Where the window controls and logo sit in the top bar. Detected from your platform unless you pick one.',
							options: [
								{ value: 'auto', label: 'Automatic' },
								{ value: 'windows', label: 'Windows' },
								{ value: 'macos', label: 'macOS' },
								{ value: 'linux', label: 'Linux' }
							]
						} satisfies SettingDef
					]
				: []),
			{
				key: 'appearance.compact_tabs',
				type: 'boolean',
				control: 'toggle',
				group: 'Tabs',
				label: 'Compact Tabs',
				description: 'Use smaller tabs in the top bar.'
			},
			{
				key: 'appearance.collapse_pinned_tabs',
				type: 'boolean',
				control: 'toggle',
				group: 'Tabs',
				label: 'Collapse Pinned Tabs',
				description: 'Shrink pinned tabs down to just their icon.'
			},
			{
				key: 'appearance.sidebar',
				type: 'boolean',
				control: 'toggle',
				group: 'Interface',
				label: 'Sidebar',
				description: 'Show projects, account and settings in a rail on the left.'
			},
			{
				key: 'appearance.ui_scale_percent',
				type: 'number',
				control: 'select',
				group: 'Interface',
				label: 'UI Scale',
				description: 'Scale of the entire interface.',
				min: 25,
				max: 500,
				unit: '%',
				options: [75, 90, 100, 110, 125, 150, 175, 200].map((v) => ({
					value: v,
					label: `${v}%`
				})),
				allowCustom: true
			},
			{
				key: 'appearance.max_page_width',
				type: 'number',
				control: 'select',
				group: 'Interface',
				label: 'Document Width',
				description: 'How wide a document reads, in pixels.',
				min: 400,
				max: 3000,
				step: 50,
				unit: 'px',
				options: DOC_WIDTH_OPTIONS,
				allowCustom: true
			},
			{
				key: 'appearance.max_view_width',
				type: 'number',
				control: 'select',
				group: 'Interface',
				label: 'Page Width',
				description: 'How wide pages other than documents read, in pixels.',
				min: 400,
				max: 3000,
				step: 50,
				unit: 'px',
				options: WIDTH_OPTIONS,
				allowCustom: true
			}
		]
	},
	{
		id: 'editor',
		label: 'Editor',
		settings: [
			{
				key: 'editor.mode',
				type: 'string',
				control: 'select',
				label: 'Mode',
				description: 'Live renders the markdown as you type. Source shows it as written.',
				options: [
					{ value: 'live', label: 'Live' },
					{ value: 'source', label: 'Source' }
				]
			},
			{
				key: 'editor.font',
				type: 'string',
				control: 'select',
				label: 'Font',
				description: 'Typeface for document text. Code keeps the monospace font.',
				options: [
					{ value: 'Inter, system-ui, sans-serif', label: 'Inter' },
					{ value: 'Arial, Helvetica, sans-serif', label: 'Arial' },
					{ value: 'system-ui, sans-serif', label: 'System' },
					{ value: 'Verdana, Geneva, sans-serif', label: 'Verdana' },
					{ value: 'Georgia, serif', label: 'Georgia' },
					{ value: "'Times New Roman', Times, serif", label: 'Times New Roman' },
					{ value: "'Courier New', Courier, monospace", label: 'Courier New' },
					{ value: "Consolas, 'Cascadia Mono', Menlo, ui-monospace, monospace", label: 'Consolas' },
					{
						value:
							"'Cascadia Code', 'Cascadia Mono', Consolas, 'JetBrains Mono', ui-monospace, monospace",
						label: 'Monospace'
					}
				],
				installedFonts: true
			},
			{
				key: 'editor.font_size',
				type: 'number',
				control: 'stepper',
				label: 'Font Size',
				description: 'Font size in pixels for the document editor.',
				min: 8,
				max: 32,
				step: 1,
				unit: 'px'
			}
		]
	},
	{
		id: 'sources',
		label: 'General',
		settings: [
			{
				key: 'sources.deleted_retention_days',
				type: 'number',
				control: 'stepper',
				label: 'Keep deleted notes',
				description:
					'Days a deleted note stays restorable before its history is cleared. 0 keeps them forever.',
				min: 0,
				max: 3650,
				step: 1,
				unit: 'days'
			}
		]
	}
];

export interface AppInfo {
	device_key: string;
	version: string;
}

export async function getAppInfo(): Promise<AppInfo> {
	return invoke<AppInfo>('get_app_info');
}

export async function getSetting<T extends SettingValue>(key: string): Promise<T | null> {
	return invoke<T | null>('get_setting', { key });
}

export async function getAllSettings(): Promise<Settings> {
	return invoke<Settings>('get_all_settings');
}

export async function getDefaultSettings(): Promise<Settings> {
	return invoke<Settings>('get_default_settings');
}

export async function setSetting(key: string, value: SettingValue): Promise<void> {
	await invoke('set_setting_global', { key, value });
}

export async function resetSetting(key: string): Promise<void> {
	await invoke('reset_setting_global', { key });
}

export async function resetAllSettings(): Promise<void> {
	await invoke('reset_all_settings');
}

export function dotGet(root: Settings, key: string): SettingValue | null {
	let current: SettingValue = root;
	for (const segment of key.split('.')) {
		if (current === null || typeof current !== 'object' || Array.isArray(current)) return null;
		const next: SettingValue | undefined = current[segment];
		if (next === undefined) return null;
		current = next;
	}
	return current;
}

function dotSet(root: Settings, key: string, value: SettingValue): void {
	const segments = key.split('.');
	let current = root;
	for (const segment of segments.slice(0, -1)) {
		const next = current[segment];
		if (next === null || typeof next !== 'object' || Array.isArray(next)) {
			current[segment] = {};
		}
		current = current[segment] as Settings;
	}
	current[segments[segments.length - 1]] = value;
}

export function settingEquals(a: SettingValue | null, b: SettingValue | null): boolean {
	if (a === b) return true;
	if (Array.isArray(a) && Array.isArray(b)) {
		return a.length === b.length && a.every((v, i) => settingEquals(v, b[i]));
	}
	if (
		a !== null &&
		typeof a === 'object' &&
		!Array.isArray(a) &&
		b !== null &&
		typeof b === 'object' &&
		!Array.isArray(b)
	) {
		const keys = Object.keys(a);
		return (
			keys.length === Object.keys(b).length &&
			keys.every((k) => settingEquals(a[k] ?? null, b[k] ?? null))
		);
	}
	return false;
}

const settingListeners = new Set<() => void>();

export function onSettingChange(listener: () => void): () => void {
	settingListeners.add(listener);
	return () => settingListeners.delete(listener);
}

export class SettingsState {
	defaults: Settings = $state({});
	values: Settings = $state({});

	async load(): Promise<void> {
		const [defaults, values] = await Promise.all([getDefaultSettings(), getAllSettings()]);
		this.defaults = defaults;
		this.values = values;
		if (import.meta.env.DEV) this.validateRegistry();
	}

	get<T extends SettingValue>(key: string): T | null {
		return dotGet(this.values, key) as T | null;
	}

	getDefault<T extends SettingValue>(key: string): T | null {
		return dotGet(this.defaults, key) as T | null;
	}

	isModified(key: string): boolean {
		return !settingEquals(this.get(key), this.getDefault(key));
	}

	async set(key: string, value: SettingValue): Promise<void> {
		dotSet(this.values, key, value);
		await setSetting(key, value);
		for (const listener of settingListeners) listener();
	}

	async reset(key: string): Promise<void> {
		const def = this.getDefault(key);
		if (def !== null) dotSet(this.values, key, $state.snapshot(def as unknown) as SettingValue);
		await resetSetting(key);
		for (const listener of settingListeners) listener();
	}

	private validateRegistry(): void {
		for (const category of SETTINGS_REGISTRY) {
			for (const def of category.settings) {
				if (dotGet(this.defaults, def.key) === null) {
					console.warn(`settings registry key missing from defaults: ${def.key}`);
				}
			}
		}
	}
}

// the live settings, for code outside the session tree (built-in field config reads them)
export let appSettings: SettingsState | null = null;
export function registerSettings(s: SettingsState): void {
	appSettings = s;
}

export function foldersHidden(): boolean {
	return appSettings?.get<string>('general.folders') === 'hide';
}
