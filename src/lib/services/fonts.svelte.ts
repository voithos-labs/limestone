import { invoke } from '@tauri-apps/api/core';
import type { MenuEntry } from '#lib/overlays.svelte.js';
import type { SettingOption } from '#lib/models/Settings.svelte.js';

let installed: string[] = $state.raw([]);
let asked = false;

export function loadFonts(): void {
	if (asked) return;
	asked = true;
	invoke<string[]>('list_fonts')
		.then((names) => (installed = names.filter(fontLoads)))
		.catch((e) => console.error('list fonts failed', e));
}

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

export function fontName(font: string): string {
	return font.split(',')[0].replace(/['"]/g, '').trim();
}

export function fontItems(options: SettingOption[], current: string | null): MenuEntry[] {
	const presets = options.map((o) => ({
		value: String(o.value),
		label: o.label,
		font: String(o.value)
	}));
	const listed = new Set(presets.map((p) => p.label));
	const others = installed
		.filter((name) => !listed.has(name) && !/['\\]/.test(name))
		.map((name) => ({ value: fontStack(name), label: name, font: fontStack(name) }));
	if (current && ![...presets, ...others].some((o) => o.value === current))
		presets.push({ value: current, label: fontName(current), font: current });
	return others.length
		? [...presets, { kind: 'divider', section: 'On this computer' }, ...others]
		: presets;
}
