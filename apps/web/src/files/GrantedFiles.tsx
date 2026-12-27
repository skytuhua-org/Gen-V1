import { useCallback, useEffect, useState } from 'react';
import { Folder } from 'lucide-react';
import { drainBoundedBody } from '../bounded-stream';
import type { Snapshot } from '../../../../packages/contracts';
import { Select } from '../../../../packages/ui-shell/Select';
import { getResourceContent, getResourceTree } from '../api';
import { PanelEmptyState, plainErrorText } from '../PanelEmptyState';
import { FilesView, type FilesEntry } from './FilesView';
import { useFilesRead } from './useFilesRead';

type GrantedPreview =
  | { kind: 'text'; text: string }
  | { kind: 'image'; blob: Blob }
  | { kind: 'unsupported' };

export function GrantedFiles({
  snapshot,
  threadId,
  preferredResourceId,
}: {
  snapshot: Snapshot;
  threadId?: string;
  preferredResourceId?: string;
}) {
  return (
    <GrantSelection
      key={JSON.stringify([threadId, preferredResourceId])}
      grants={snapshot.resources.filter(item => item.threadId === threadId)}
      preferredResourceId={preferredResourceId}
    />
  );
}

function GrantSelection({
  grants,
  preferredResourceId,
}: {
  grants: Snapshot['resources'];
  preferredResourceId?: string;
}) {
  const [resourceId, setResourceId] = useState(preferredResourceId ?? '');
  const active = grants.some(item => item.id === resourceId)
    ? resourceId
    : (grants[0]?.id ?? '');
  const activeGrant = grants.find(grant => grant.id === active);
  const selector = (
    <label className="files-grant-selector">
      <span className="sr-only">Granted resource</span>
      <Select
        aria-label={`${activeGrant?.label ?? ''}, granted resource`}
        value={active}
        onValueChange={setResourceId}
        options={grants.map(grant => ({ value: grant.id, label: grant.label }))}
      />
    </label>
  );
  if (!active) {
    return (
      <PanelEmptyState
        icon={<Folder size={22} />}
        message="Files you attach to this thread appear here."
      />
    );
  }
  return <GrantedReader key={active} active={active} selector={selector} />;
}

function GrantedReader({
  active,
  selector,
}: {
  active: string;
  selector: React.ReactNode;
}) {
  const [path, setPath] = useState('');
  const [selected, setSelected] = useState<FilesEntry | null>(null);
  const readFolder = useCallback(
    (signal: AbortSignal) => getResourceTree(active, path, signal),
    [active, path],
  );
  const readFile = useCallback(
    async (signal: AbortSignal): Promise<GrantedPreview> => {
      if (/\.(pdf|zip|db|sqlite|sqlite3|exe|dll|bin|woff2?|ttf)$/i.test(selected!.name)) {
        return { kind: 'unsupported' };
      }
      const response = await getResourceContent(active, selected!.path, signal);
      if (!response.ok) {
        throw new Error(plainErrorText(`File preview could not be read (${response.status})`, 'This file could not be read.'));
      }
      const mime = response.headers.get('content-type') ?? '';
      const image = /^image\/(png|jpeg|gif|webp)$/.test(mime);
      const limit = image ? 10 * 1024 * 1024 : 1024 * 1024;
      if (Number(response.headers.get('content-length')) > limit) {
        await response.body?.cancel();
        throw new Error(
          image
            ? 'Image preview is limited to 10 MiB.'
            : 'Text preview is limited to 1 MiB. Download the file to inspect it.',
        );
      }
      if (!response.body) throw new Error('The file response was empty.');
      const bytes = await drainBoundedBody(
        response.body,
        limit,
        () => new Error('This file exceeds the preview size limit.'),
      );
      signal.throwIfAborted();
      if (image) return { kind: 'image', blob: new Blob([bytes], { type: mime }) };
      if (bytes.subarray(0, 4096).includes(0)) return { kind: 'unsupported' };
      try {
        return { kind: 'text', text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        throw new Error('Text preview requires UTF-8. Download this file to open it in another app.');
      }
    },
    [active, selected?.path, selected?.name],
  );

  const folder = useFilesRead(path, true, readFolder);
  const preview = useFilesRead(selected?.path ?? '', !!selected, readFile);
  const value = selected ? preview.value : null;
  const download = selected
    ? `/api/resources/${encodeURIComponent(active)}/content${selected.path ? '?path=' + encodeURIComponent(selected.path) : ''}`
    : undefined;

  return (
    <FilesView
      source="granted"
      path={path}
      selector={selector}
      folder={folder}
      selected={selected}
      download={download}
      preview={{
        ...preview,
        body:
          value?.kind === 'image' ? (
            <GrantedImage blob={value.blob} name={selected!.name} />
          ) : value?.kind === 'text' ? (
            value.text === '' ? (
              <p className="files-message">Empty text file</p>
            ) : (
              <pre>{value.text}</pre>
            )
          ) : value?.kind === 'unsupported' ? (
            <p className="files-message">
              This file has no inline preview. Download it to inspect it.
            </p>
          ) : null,
      }}
      limitNote={
        folder.value?.truncated
          ? 'Showing the first 300 entries. Open a subfolder to continue.'
          : undefined
      }
      onDirectory={next => {
        setPath(next);
        setSelected(null);
      }}
      onSelect={entry => {
        if (selected?.path === entry.path) preview.refresh();
        else setSelected(entry);
      }}
      onBackFromFile={() => setSelected(null)}
      onRefresh={() => {
        folder.refresh();
        if (selected) preview.refresh();
      }}
      onRetryFolder={folder.refresh}
      onRetryFile={preview.refresh}
    />
  );
}

function GrantedImage({ blob, name }: { blob: Blob; name: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url ? <img src={url} alt={name} /> : null;
}
