// Keep file identity raw for reads; render invisible filename characters explicitly.
export function displayFilePath(path: string): string {
	return path.replace(/[\x01-\x1f\x7f]/g, (character) =>
		character === "\t"
			? "\\t"
			: character === "\n"
				? "\\n"
				: character === "\r"
					? "\\r"
					: `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

export interface FilesEntry {
	name: string;
	path: string;
	kind: string;
	bytes?: number;
	terminalDirectoryProof?: string;
}
