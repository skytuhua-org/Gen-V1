import type {WebContents} from 'electron';

const pending = new Map<WebContents, number>();

/** Cross-feature pending export registry. The memory and thread guards both
 * listen on the same session; this lets the non-owning guard leave an owned
 * event for the other feature instead of vetoing it first. */
export function addExportDownloadPending(contents: WebContents): () => void {
  pending.set(contents, (pending.get(contents) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (pending.get(contents) ?? 1) - 1;
    if (count > 0) pending.set(contents, count); else pending.delete(contents);
  };
}

export function hasExportDownloadPending(contents: WebContents): boolean {
  return (pending.get(contents) ?? 0) > 0;
}
