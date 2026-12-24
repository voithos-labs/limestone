import { convertFileSrc, invoke } from '@tauri-apps/api/core';

export function globalCoverUrl(ref: string): string {
	return `${convertFileSrc(ref, 'appasset')}?cors`;
}

export function importGlobalAsset(srcPath: string, maxEdge?: number): Promise<string> {
	return invoke<string>('import_global_asset', { srcPath, maxEdge: maxEdge ?? null });
}

export function importGlobalAssetBytes(
	data: ArrayBuffer | Uint8Array,
	ext: string,
	maxEdge?: number
): Promise<string> {
	return invoke<string>('import_global_asset_bytes', {
		data: toBase64(data),
		ext,
		maxEdge: maxEdge ?? null
	});
}

export function importSourceAsset(
	sourceId: string,
	srcPath: string,
	stem?: string,
	maxEdge?: number
): Promise<string> {
	return invoke<string>('import_source_asset', {
		sourceId,
		srcPath,
		stem: stem ?? null,
		maxEdge: maxEdge ?? null
	});
}

export function importSourceAssetBytes(
	sourceId: string,
	data: ArrayBuffer | Uint8Array,
	ext: string,
	stem?: string,
	maxEdge?: number
): Promise<string> {
	return invoke<string>('import_source_asset_bytes', {
		sourceId,
		data: toBase64(data),
		ext,
		stem: stem ?? null,
		maxEdge: maxEdge ?? null
	});
}

export function deleteSourceAsset(sourceId: string, relPath: string): Promise<void> {
	return invoke<void>('delete_source_asset', { sourceId, relPath });
}

export const MIME_EXTS: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/gif': 'gif',
	'image/webp': 'webp',
	'image/svg+xml': 'svg',
	'image/bmp': 'bmp',
	'image/avif': 'avif'
};

// %XX-escapes what would break a link's destination. the editor keeps these escapes as
// written when it rewrites a link (a width drag, say), so a path limestone wrote still reads
// back as the same URL
export function encodeDestination(url: string): string {
	return url.replace(
		/[ \t\r\n()"'\\]/g,
		(c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')
	);
}

export function toBase64(data: ArrayBuffer | Uint8Array): string {
	const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
	let bin = '';
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(bin);
}

export function fromBase64(s: string): Uint8Array {
	const bin = atob(s);
	const bytes = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) {
		bytes[i] = bin.charCodeAt(i);
	}
	return bytes;
}
