// Decoded-dimension sniffing for raster images served through the host image
// boundary. Encoded bytes stay small even for decompression bombs, so the
// allowlist signature check alone cannot bound what a renderer will allocate;
// these parsers read only header fields and container block boundaries — never
// full image data.

export interface ImageDimensions {
	width: number;
	height: number;
	animated: boolean;
}

// PNG: 8-byte signature, then a complete IHDR chunk. Width and height are
// nonzero unsigned big-endian fields; an acTL chunk before IDAT marks APNG.
function sniffPng(data: Buffer): ImageDimensions | null {
	if (data.length < 33) return null;
	if (data.readUInt32BE(8) !== 13 || data.toString("ascii", 12, 16) !== "IHDR") return null;
	const width = data.readUInt32BE(16),
		height = data.readUInt32BE(20);
	if (width === 0 || height === 0) return null;
	let animated = false,
		offset = 8;
	while (offset + 8 <= data.length) {
		const length = data.readUInt32BE(offset),
			type = data.toString("ascii", offset + 4, offset + 8);
		if (length > data.length - offset - 12) return null;
		if (type === "acTL") {
			if (length !== 8) return null;
			animated = true;
			break;
		}
		if (type === "IDAT") break;
		offset += 12 + length;
	}
	return { width, height, animated };
}

// JPEG: walk marker segments after SOI; the first start-of-frame marker carries
// the precision byte then height(2 BE) width(2 BE). Scan data starts at SOS, so
// bytes after SOS must never be reinterpreted as structural SOF evidence.
function sniffJpeg(data: Buffer): ImageDimensions | null {
	if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
	let offset = 2;
	while (offset + 4 <= data.length) {
		if (data[offset] !== 0xff) return null;
		// Markers may be preceded by any number of 0xff fill bytes.
		if (data[offset + 1] === 0xff) {
			offset += 1;
			continue;
		}
		const marker = data[offset + 1]!;
		if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
			offset += 2;
			continue;
		}
		if (marker === 0xd9 || marker === 0xda) return null;
		const length = data.readUInt16BE(offset + 2);
		if (length < 2 || offset + 2 + length > data.length) return null;
		const sof =
			marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
		if (sof) {
			if (offset + 9 > data.length) return null;
			const height = data.readUInt16BE(offset + 5),
				width = data.readUInt16BE(offset + 7);
			if (width === 0 || height === 0) return null;
			return { width, height, animated: false };
		}
		offset += 2 + length;
	}
	return null;
}

// GIF: logical screen descriptor width(2 LE) height(2 LE), followed by bounded
// container blocks. Counting image separators distinguishes a multi-frame GIF
// from a single-frame image without decoding pixel data.
function sniffGif(data: Buffer): ImageDimensions | null {
	if (data.length < 13) return null;
	const width = data.readUInt16LE(6),
		height = data.readUInt16LE(8);
	if (width === 0 || height === 0) return null;
	let offset = 13;
	const screenPacked = data[10]!;
	if ((screenPacked & 0x80) !== 0) {
		const tableBytes = 3 * (1 << ((screenPacked & 0x07) + 1));
		if (offset + tableBytes > data.length) return null;
		offset += tableBytes;
	}
	const skipSubblocks = (): boolean => {
		while (true) {
			if (offset >= data.length) return false;
			const size = data[offset]!;
			offset += 1;
			if (size === 0) return true;
			if (size > data.length - offset) return false;
			offset += size;
		}
	};
	let frames = 0,
		complete = false;
	while (offset < data.length) {
		const introducer = data[offset]!;
		offset += 1;
		if (introducer === 0x3b) {
			complete = true;
			break;
		}
		if (introducer === 0x21) {
			if (offset >= data.length) return null;
			offset += 1; // extension label
			if (!skipSubblocks()) return null;
			continue;
		}
		if (introducer !== 0x2c) return null;
		if (offset + 9 > data.length) return null;
		const frameWidth = data.readUInt16LE(offset + 4),
			frameHeight = data.readUInt16LE(offset + 6),
			framePacked = data[offset + 8]!;
		if (frameWidth === 0 || frameHeight === 0) return null;
		frames += 1;
		offset += 9;
		if ((framePacked & 0x80) !== 0) {
			const tableBytes = 3 * (1 << ((framePacked & 0x07) + 1));
			if (offset + tableBytes > data.length) return null;
			offset += tableBytes;
		}
		if (offset >= data.length) return null;
		offset += 1; // LZW minimum code size
		if (!skipSubblocks()) return null;
	}
	if (!complete) return null;
	return { width, height, animated: frames > 1 };
}

// WebP: RIFF container; VP8X canvas minus one as 24-bit LE, VP8L 14-bit fields,
// VP8 lossy frame header dimensions masked to 14 bits after its start code.
function sniffWebp(data: Buffer): ImageDimensions | null {
	if (data.length < 20 || data.toString("ascii", 0, 4) !== "RIFF" || data.toString("ascii", 8, 12) !== "WEBP") return null;
	const kind = data.toString("ascii", 12, 16),
		chunkLength = data.readUInt32LE(16);
	if (kind === "VP8X") {
		if (chunkLength < 10 || data.length < 30) return null;
		return {
			width: 1 + data.readUIntLE(24, 3),
			height: 1 + data.readUIntLE(27, 3),
			animated: (data[20]! & 0x02) !== 0,
		};
	}
	if (kind === "VP8L") {
		if (chunkLength < 5 || data.length < 25 || data[20] !== 0x2f) return null;
		const bits = data.readUInt32LE(21);
		return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, animated: false };
	}
	if (kind === "VP8 ") {
		if (chunkLength < 10 || data.length < 30) return null;
		if (data[23] !== 0x9d || data[24] !== 0x01 || data[25] !== 0x2a) return null;
		const width = data.readUInt16LE(26) & 0x3fff,
			height = data.readUInt16LE(28) & 0x3fff;
		if (width === 0 || height === 0) return null;
		return { width, height, animated: false };
	}
	return null;
}

/** Header-only dimension sniffing for the allowlisted raster formats; SVG is a
 *  vector format with no raster decode allocation and is never sniffed. Null
 *  means the header could not be parsed, not that the image is small. */
export function sniffImageDimensions(
	extension: string,
	data: Buffer,
): ImageDimensions | null {
	switch (extension) {
		case ".png":
			return sniffPng(data);
		case ".jpg":
		case ".jpeg":
			return sniffJpeg(data);
		case ".gif":
			return sniffGif(data);
		case ".webp":
			return sniffWebp(data);
		default:
			return null;
	}
}
