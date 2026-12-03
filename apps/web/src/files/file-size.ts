const byteCount = new Intl.NumberFormat();
const sizeUnits = ["KB", "MB", "GB", "TB"] as const;

export function formatFileSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
	if (bytes < 1024) return `${byteCount.format(bytes)} B`;
	let value = bytes, unit = "KB";
	for (const next of sizeUnits) {
		unit = next;
		value /= 1024;
		if (value < 1024 || next === "TB") break;
	}
	const rounded = value < 10 ? Math.round(value * 10) / 10 : Math.round(value);
	return `${rounded} ${unit}`;
}

export function formatExactBytes(bytes: number): string {
	return `${byteCount.format(bytes)} bytes`;
}
