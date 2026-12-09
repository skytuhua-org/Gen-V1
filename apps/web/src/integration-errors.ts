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
 if(/ENOENT|no such file|cannot find|not found/i.test(raw))return 'The integration inventory could not be read because some harness files are missing. Reinstalling or repairing the harness usually fixes this.';
 if(/EACCES|EPERM|permission denied|access is denied/i.test(raw))return 'The integration inventory could not be read because the harness does not have permission to access it.';
 return 'The integration inventory could not be loaded. The technical details below may help diagnose the problem.';
}
