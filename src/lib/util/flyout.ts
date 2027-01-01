export function besideMenu(
	anchor: HTMLElement | null,
	size: { width: number; height: number }
): { top: number; left: number } | null {
	const menu = anchor?.closest('.ctx-menu')?.getBoundingClientRect();
	if (!anchor || !menu) return null;
	const row = anchor.getBoundingClientRect();
	const right = row.right + 2;
	const left = right + size.width > window.innerWidth - 8 ? menu.left - size.width - 2 : right;
	return {
		top: Math.round(Math.max(8, Math.min(row.top - 4, window.innerHeight - 8 - size.height))),
		left: Math.round(Math.max(8, Math.min(left, window.innerWidth - 8 - size.width)))
	};
}
