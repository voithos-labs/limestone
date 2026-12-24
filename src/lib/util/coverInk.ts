const luminance = (rgb: number[]) => {
	const [r, g, b] = rgb.map((v) =>
		v <= 10 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4
	);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export function readInk(
	img: HTMLImageElement,
	box: DOMRect,
	text: DOMRect,
	x: number,
	y: number,
	z: number,
	contrast: number,
	surface: string
): { ink: string; best: string; dim: number } {
	const W = 48;
	const H = 12;
	const scale = Math.max(box.width / img.naturalWidth, box.height / img.naturalHeight) * z;
	const w = img.naturalWidth * scale;
	const h = img.naturalHeight * scale;
	const left = box.left + ((box.width - w) * x) / 100 - text.left;
	const top = box.top + ((box.height - h) * y) / 100 - text.top;
	const kx = W / text.width;
	const ky = H / text.height;
	const canvas = document.createElement('canvas');
	canvas.width = W;
	canvas.height = H;
	const ctx = canvas.getContext('2d')!;
	ctx.imageSmoothingQuality = 'high';
	ctx.fillStyle = surface;
	ctx.fillRect(0, 0, W, H);
	ctx.drawImage(img, left * kx, top * ky, w * kx, h * ky);
	const { data } = ctx.getImageData(0, 0, W, H);
	const mean = [0, 0, 0];
	const lums: number[] = [];
	for (let i = 0; i < data.length; i += 4) {
		const rgb = [data[i], data[i + 1], data[i + 2]];
		rgb.forEach((v, c) => (mean[c] += v / (W * H)));
		lums.push(luminance(rgb));
	}
	lums.sort((a, b) => a - b);
	const worst = (tone: number[]) => {
		const own = luminance(tone);
		const at = lums[Math.floor(lums.length * (own > 0.5 ? 0.9 : 0.1))];
		return (Math.max(own, at) + 0.05) / (Math.min(own, at) + 0.05);
	};
	const pale = mean.map((v) => Math.round(v * 0.12 + 255 * 0.88));
	const deep = mean.map((v) => Math.round(v * 0.2));
	const best = worst(pale) >= worst(deep) ? pale : deep;
	const css = `rgb(${best.join(' ')})`;
	if (worst(best) >= 3) return { ink: css, best: css, dim: 0 };
	const target = (luminance(pale) + 0.05) / contrast - 0.05;
	const bright = lums[Math.floor(lums.length * 0.9)];
	return {
		ink: `rgb(${pale.join(' ')})`,
		best: css,
		dim: Math.min(0.5, Math.max(0.1, 1 - (target / bright) ** (1 / 2.2)))
	};
}
