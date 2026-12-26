/** Plain-language presentation for raw integration failure diagnostics (#1301 UI-003).
 * Raw system errors (ENOENT, EACCES, …) are meaningless to most users; the settings
 * surface shows human guidance with the raw text behind a details disclosure. */
export function integrationPlainError(raw:string,name:string):string{
 if(/ENOENT|no such file|cannot find|not found/i.test(raw))return `${name} could not start because some of its local files are missing. Repairing or reinstalling the integration usually fixes this.`;
 if(/EACCES|EPERM|permission denied|access is denied/i.test(raw))return `${name} could not start because the harness does not have permission to read its files. Check the file permissions for the installation folder.`;
 if(/ETIMEDOUT|ECONNREFUSED|ECONNRESET|network|socket/i.test(raw))return `${name} could not be reached. Check your network connection and try again.`;
 return `${name} could not start. The technical details below may help diagnose the problem.`;
}
export function inventoryPlainError(raw:string):string{
 if(/ENOENT|no such file|cannot find|not found/i.test(raw))return 'Integrations could not be loaded because some app files are missing. Reinstall Gen V1 to fix this.';
 if(/EACCES|EPERM|permission denied|access is denied/i.test(raw))return 'Integrations could not be loaded because Gen V1 has no permission to read them.';
 return 'Integrations could not be loaded.';
}
