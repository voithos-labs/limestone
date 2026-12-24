import { invoke } from '@tauri-apps/api/core';

const DEFAULT_FONT = 'Inter, system-ui, sans-serif';

// ── Themes ──────────────────────────────────────────────────────────────────────────

export interface Theme {
	name: string;
	type: 'dark' | 'light';
	variables: Record<string, string>;
	fontFamily?: string;
	backdrop?: 'mica' | 'mica-alt';
	wash?: string;
}

export const STONE_DARK: Theme = {
	name: 'Stone',
	type: 'dark',
	wash: 'rgba(255, 255, 255, 0.045)',
	variables: {
		'color-bg': '#2d3033',
		'color-surface': '#1A1C1D',
		'color-border': '#3A3D40',
		'color-text-primary': '#FFFFFF',
		'color-text-secondary': '#E6E5E5',
		'color-ui-dulled': '#AFB1B3',
		'color-ui-muted': '#A4A4A4',
		'color-accent': '#C56836',
		'color-accent-primary': '#567B67',
		'color-error': '#ff5f57',
		// A var(), not the accent's literal: applyAccent rewrites --color-accent at runtime, and
		// the editor mixes its selection and search washes over this, so they follow the reader.
		'color-selection': 'var(--color-accent)',
		'radius-ui': '4px'
	}
};

export const STONE_LIGHT: Theme = {
	name: 'Stone',
	type: 'light',
	backdrop: 'mica-alt',
	wash: 'rgba(0, 0, 0, 0.04)',
	variables: {
		'color-bg': '#ece6e9',
		'color-surface': '#FFFFFF',
		'color-border': '#D0CCD0',
		'color-text-primary': '#000000',
		'color-text-secondary': '#232325',
		'color-ui-dulled': '#5C5F62',
		'color-ui-muted': '#787a7c',
		'color-accent': '#C56836',
		'color-accent-primary': '#567B67',
		'color-error': '#d03025',
		'color-selection': 'var(--color-accent)',
		'radius-ui': '4px'
	}
};

export const SOFT_DARK: Theme = {
	name: 'Soft',
	type: 'dark',
	wash: 'rgba(255, 255, 255, 0.045)',
	variables: {
		'color-bg': '#2c2c2a',
		'color-surface': '#1a1a19',
		'color-border': '#3e3e3b',
		'color-text-primary': '#e8e8e5',
		'color-text-secondary': '#cfcfca',
		'color-ui-dulled': '#a3a39d',
		'color-ui-muted': '#8f8f89',
		'color-accent': '#C56836',
		'color-accent-primary': '#567B67',
		'color-error': '#ff5f57',
		'color-selection': 'var(--color-accent)',
		'radius-ui': '4px'
	}
};

export const SOFT_LIGHT: Theme = {
	name: 'Soft',
	type: 'light',
	backdrop: 'mica-alt',
	wash: 'rgba(0, 0, 0, 0.04)',
	variables: {
		'color-bg': '#dfddd7',
		'color-surface': '#efeee9',
		'color-border': '#c9c7c0',
		'color-text-primary': '#2a2a27',
		'color-text-secondary': '#4a4a45',
		'color-ui-dulled': '#71716a',
		'color-ui-muted': '#83837b',
		'color-accent': '#C56836',
		'color-accent-primary': '#567B67',
		'color-error': '#d03025',
		'color-selection': 'var(--color-accent)',
		'radius-ui': '4px'
	}
};

export const HIGH_CONTRAST_DARK: Theme = {
	name: 'High Contrast',
	type: 'dark',
	variables: {
		'color-bg': '#1e2124',
		'color-surface': '#000000',
		'color-border': '#cfd3d6',
		'color-text-primary': '#ffffff',
		'color-text-secondary': '#f0f1f2',
		'color-ui-dulled': '#d2d5d8',
		'color-ui-muted': '#b6babd',
		'color-accent': '#7ed3a4',
		'color-accent-primary': '#7ed3a4',
		'color-error': '#ff8f87',
		'focus-ring': '#ffffff',
		'focus-border': '#ffffff',
		'radius-ui': '4px'
	}
};

export const HIGH_CONTRAST_LIGHT: Theme = {
	name: 'High Contrast',
	type: 'light',
	backdrop: 'mica-alt',
	variables: {
		'color-bg': '#dcdee1',
		'color-surface': '#ffffff',
		'color-border': '#2b2e31',
		'color-text-primary': '#000000',
		'color-text-secondary': '#121314',
		'color-ui-dulled': '#333638',
		'color-ui-muted': '#414447',
		'color-accent': '#234b36',
		'color-accent-primary': '#234b36',
		'color-error': '#85110a',
		'focus-ring': '#000000',
		'focus-border': '#000000',
		'radius-ui': '4px'
	}
};

export const GRAPHITE: Theme = {
	name: 'Graphite',
	type: 'dark',
	wash: 'rgba(255, 255, 255, 0.045)',
	variables: {
		'color-bg': '#333337',
		'color-surface': '#1b1b1d',
		'color-border': '#424247',
		'color-text-primary': '#f5f5f7',
		'color-text-secondary': '#d4d4d8',
		'color-ui-dulled': '#a9a9ae',
		'color-ui-muted': '#8e8e93',
		'color-accent': '#409cff',
		'color-accent-primary': '#409cff',
		'color-error': '#ff6961',
		'color-selection': 'var(--color-accent)',
		'radius-ui': '6px'
	}
};

export const FLUENT: Theme = {
	name: 'Fluent',
	type: 'dark',
	variables: {
		'color-bg': '#191919',
		'color-surface': '#323232',
		'color-border': '#4a4a4a',
		'color-text-primary': '#ffffff',
		'color-text-secondary': '#cfcfcf',
		'color-ui-dulled': '#a6a6a6',
		'color-ui-muted': '#8f8f8f',
		'color-accent': '#4cc2ff',
		'color-accent-primary': '#4cc2ff',
		'color-error': '#ff99a4',
		'color-selection': 'var(--color-accent)',
		'radius-ui': '4px'
	}
};

export const INK: Theme = {
	name: 'Ink',
	type: 'dark',
	variables: {
		'color-bg': '#222226',
		'color-surface': '#050507',
		'color-border': '#303036',
		'color-text-primary': '#ededf0',
		'color-text-secondary': '#c9c9cf',
		'color-ui-dulled': '#9d9da4',
		'color-ui-muted': '#86868d',
		'color-accent': '#ff9f0a',
		'color-accent-primary': '#ff9f0a',
		'color-error': '#ff6961',
		'color-selection': 'var(--color-accent)',
		'radius-ui': '6px'
	}
};

export const MIDNIGHT: Theme = {
	name: 'Midnight',
	type: 'dark',
	wash: 'rgba(255, 255, 255, 0.045)',
	variables: {
		'color-bg': '#2a3140',
		'color-surface': '#141922',
		'color-border': '#36405a',
		'color-text-primary': '#eef1f6',
		'color-text-secondary': '#c9d0dc',
		'color-ui-dulled': '#9aa3b4',
		'color-ui-muted': '#848d9e',
		'color-accent': '#64d2ff',
		'color-accent-primary': '#64d2ff',
		'color-error': '#ff7b72',
		'color-selection': 'var(--color-accent)',
		'radius-ui': '6px'
	}
};

export const DEFAULT_THEME_KEYS = { dark: 'stone-dark', light: 'stone-light' } as const;

export const BUILTIN_THEMES: Record<string, Theme> = {
	'stone-dark': STONE_DARK,
	'soft-dark': SOFT_DARK,
	'high-contrast-dark': HIGH_CONTRAST_DARK,
	'stone-light': STONE_LIGHT,
	'soft-light': SOFT_LIGHT,
	'high-contrast-light': HIGH_CONTRAST_LIGHT,
	graphite: GRAPHITE,
	fluent: FLUENT,
	ink: INK,
	midnight: MIDNIGHT
};

// ── Accents ─────────────────────────────────────────────────────────────────────────

export interface AccentPreset {
	name: string;
	light: string;
	dark: string;
}

export const ACCENT_PRESETS: Record<string, AccentPreset> = {
	// ordered as they read against the shipped themes: the warm neutrals first, then the cool
	// ones, then grey. Copper is the themes' own accent and sits first as "theme default"
	sage: { name: 'Sage', light: '#567B67', dark: '#6b9180' },
	violet: { name: 'Violet', light: '#75689a', dark: '#8d7fb5' },
	rose: { name: 'Rose', light: '#a05e72', dark: '#b87990' },
	amber: { name: 'Amber', light: '#a3812f', dark: '#c2a04a' },
	teal: { name: 'Teal', light: '#3f7f7a', dark: '#569a94' },
	slate: { name: 'Slate', light: '#5b7286', dark: '#6d8ba3' },
	mono: { name: 'Mono', light: '#5c5c5c', dark: '#9a9a9a' }
};

const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function hexLuminance(hex: string): number {
	let h = hex.replace('#', '');
	if (h.length === 3)
		h = h
			.split('')
			.map((c) => c + c)
			.join('');
	const n = parseInt(h, 16);
	const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
		const c = v / 255;
		return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function hexAlpha(hex: string, alpha: number): string {
	let h = hex.replace('#', '');
	if (h.length === 3)
		h = h
			.split('')
			.map((c) => c + c)
			.join('');
	const n = parseInt(h, 16);
	return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function hexMix(hex: string, other: string, weight: number): string {
	const rgb = (h: string) => {
		let v = h.replace('#', '');
		if (v.length === 3)
			v = v
				.split('')
				.map((c) => c + c)
				.join('');
		const n = parseInt(v, 16);
		return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
	};
	const a = rgb(hex);
	const b = rgb(other);
	const mixed = a.map((v, i) => Math.round(v * weight + b[i] * (1 - weight)));
	return '#' + mixed.map((v) => v.toString(16).padStart(2, '0')).join('');
}

function rgbChannels(hex: string): string {
	return hexAlpha(hex, 1).slice(5, -3).replaceAll(',', '');
}

function setAccentTints(root: HTMLElement, accent: string, contrast: string) {
	if (!HEX_RE.test(accent)) return;
	root.style.setProperty('--color-accent-rgb', rgbChannels(accent));
	root.style.setProperty('--accent-a9', hexAlpha(accent, 0.09));
	root.style.setProperty('--accent-a14', hexAlpha(accent, 0.14));
	root.style.setProperty('--accent-a22', hexAlpha(accent, 0.22));
	root.style.setProperty('--accent-a30', hexAlpha(accent, 0.3));
	root.style.setProperty('--accent-a45', hexAlpha(accent, 0.45));
	root.style.setProperty('--accent-contrast-a72', hexAlpha(contrast, 0.72));
}

function accentContrast(hex: string): string {
	if (!HEX_RE.test(hex)) return '#ffffff';
	return hexLuminance(hex) > 0.45 ? '#1a1c1d' : '#ffffff';
}

export function resolveAccent(
	setting: string,
	type: 'dark' | 'light'
): { accent: string; contrast: string } | null {
	const preset = ACCENT_PRESETS[setting];
	if (preset) {
		const hex = type === 'dark' ? preset.dark : preset.light;
		return { accent: hex, contrast: accentContrast(hex) };
	}
	if (HEX_RE.test(setting)) {
		const lum = hexLuminance(setting);
		let accent = setting;
		if (type === 'dark' && lum < 0.08) accent = hexMix(setting, '#ffffff', 0.72);
		else if (type === 'light' && lum > 0.6) accent = hexMix(setting, '#000000', 0.72);
		return { accent, contrast: accentContrast(setting) };
	}
	return null;
}

// ── Applying to the document ────────────────────────────────────────────────────────

/**
 * Reactive copy of `root.dataset.themeType`, for anything needing the mode as a value rather
 * than a CSS selector. Starts light, not at DEFAULT_THEME: before applyTheme runs the attribute
 * is unset and the document renders app.css's `:root` block, which is the light palette.
 */
let themeType = $state<'dark' | 'light'>('light');

export function currentThemeType(): 'dark' | 'light' {
	return themeType;
}

let themeBackdrop = $state<'mica' | 'mica-alt'>('mica');

export function currentThemeBackdrop(): 'mica' | 'mica-alt' {
	return themeBackdrop;
}

export function applyAccent(setting: string | null, type: 'dark' | 'light') {
	if (!setting || setting === 'default') return;
	const resolved = resolveAccent(setting, type);
	if (!resolved) return;
	const root = document.documentElement;
	root.style.setProperty('--color-accent', resolved.accent);
	root.style.setProperty('--color-accent-primary', resolved.accent);
	root.style.setProperty('--color-accent-contrast', resolved.contrast);
	setAccentTints(root, resolved.accent, resolved.contrast);
}

let appliedKeys: string[] = [];

export function applyTheme(theme: Theme) {
	const root = document.documentElement;
	for (const key of appliedKeys) {
		if (!(key in theme.variables)) root.style.removeProperty(`--${key}`);
	}
	appliedKeys = Object.keys(theme.variables);
	for (const [key, value] of Object.entries(theme.variables)) {
		root.style.setProperty(`--${key}`, value);
	}
	// Preserved so the "default" accent swatch can show it while a preset override has
	// replaced --color-accent.
	const accent = theme.variables['color-accent'] ?? '#C56836';
	root.style.setProperty('--color-accent-default', accent);
	root.style.setProperty('--color-accent-contrast', accentContrast(accent));
	setAccentTints(root, accent, accentContrast(accent));
	const error = theme.variables['color-error'] ?? (theme.type === 'dark' ? '#ff5f57' : '#d03025');
	if (HEX_RE.test(error)) {
		root.style.setProperty('--error-bg', hexAlpha(error, theme.type === 'dark' ? 0.13 : 0.09));
		root.style.setProperty('--error-a18', hexAlpha(error, 0.18));
	}
	const text = theme.variables['color-text-primary'];
	if (text && HEX_RE.test(text))
		root.style.setProperty('--color-text-primary-rgb', rgbChannels(text));
	else root.style.removeProperty('--color-text-primary-rgb');
	const muted = theme.variables['color-ui-muted'];
	if (muted && HEX_RE.test(muted)) root.style.setProperty('--ui-muted-a55', hexAlpha(muted, 0.55));
	root.style.setProperty('--font-ui', theme.fontFamily ?? DEFAULT_FONT);
	root.dataset.themeType = theme.type;
	themeType = theme.type;
	themeBackdrop = theme.backdrop ?? 'mica';
	root.style.setProperty('--mica-wash', theme.wash ?? 'transparent');
	root.style.background = theme.variables['color-backdrop'] ?? '';
	document.body.style.background = '';
}

export async function applyMica(
	enabled: boolean,
	type: 'dark' | 'light',
	backdrop: 'mica' | 'mica-alt'
) {
	let on = enabled;
	try {
		await invoke('set_mica', { enabled, dark: type === 'dark', alt: backdrop === 'mica-alt' });
	} catch (e) {
		console.warn('mica unavailable:', e);
		on = false;
	}
	document.documentElement.toggleAttribute('data-mica', on);
}
