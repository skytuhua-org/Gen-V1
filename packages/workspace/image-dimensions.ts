// Decoded-dimension sniffing for raster images served through the host image
// boundary. Encoded bytes stay small even for decompression bombs, so the
// allowlist signature check alone cannot bound what a renderer will allocate;
// these parsers read only header fields — never full image data.

export interface ImageDimensions {
	width: number;
	height: number;
	animated: boolean;
}

// PNG: 8-byte signature, then IHDR length(4) type(4) width(4 BE) height(4 BE).
// An acTL chunk anywhere in the stream marks an animated PNG.
function sniffPng(data: Buffer): ImageDimensions | null {
	if (data.length < 24) return null;
	const width = data.readUInt32BE(16),
		height = data.readUInt32BE(20);
	let animated = false,
		offset = 8;
	while (offset + 8 <= data.length) {
		const length = data.readUInt32BE(offset),
			type = data.toString("ascii", offset + 4, offset + 8);
		if (type === "acTL") animated = true;
		if (type === "IDAT" || type === "acTL") break;
		offset += 12 + length;
	}
	return { width, height, animated };
}

// JPEG: walk marker segments after SOI; the first start-of-frame marker carries
// the precision byte then height(2 BE) width(2 BE).
function sniffJpeg(data: Buffer): ImageDimensions | null {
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
		if (offset + 4 > data.length) return null;
		const length = data.readUInt16BE(offset + 2);
		if (length < 2) return null;
		const sof =
			marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
		if (sof) {
			if (offset + 9 > data.length) return null;
			return {
				height: data.readUInt16BE(offset + 5),
				width: data.readUInt16BE(offset + 7),
				animated: false,
			};
		}
		offset += 2 + length;
	}
	return null;
}

// GIF: logical screen descriptor width(2 LE) height(2 LE) right after the header.
function sniffGif(data: Buffer): ImageDimensions | null {
	if (data.length < 10) return null;
	return { width: data.readUInt16LE(6), height: data.readUInt16LE(8), animated: false };
}

// WebP: RIFF container; VP8X canvas minus one as 24-bit LE, VP8L 14-bit fields,
// VP8 lossy frame header dimensions masked to 14 bits.
function sniffWebp(data: Buffer): ImageDimensions | null {
	if (data.length < 20) return null;
	const kind = data.toString("ascii", 12, 16);
	if (kind === "VP8X") {
		if (data.length < 30) return null;
		return {
			width: 1 + data.readUIntLE(24, 3),
			height: 1 + data.readUIntLE(27, 3),
			animated: (data[20]! & 0x02) !== 0,
		};
	}
	if (kind === "VP8L") {
		if (data.length < 25 || data[20] !== 0x2f) return null;
		const bits = data.readUInt32LE(21);
		return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, animated: false };
	}
	if (kind === "VP8 ") {
		if (data.length < 30) return null;
		return {
			width: data.readUInt16LE(26) & 0x3fff,
			height: data.readUInt16LE(28) & 0x3fff,
			animated: false,
		};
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
