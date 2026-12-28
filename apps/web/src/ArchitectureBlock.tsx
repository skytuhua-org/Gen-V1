import { useMemo, useState } from 'react';
import { parseArchitecture } from '../../../packages/ui-catalog/architecture-text';
import { ArchitectureView } from './ArchitectureView';
import { CopyButton } from './CopyButton';

/** An ```architecture block of an answer, drawn. It grows part by part while the answer is written. `cut` marks a block without an end. */
export function ArchitectureBlock({ code, writing, cut = false }: { code: string; writing: boolean; cut?: boolean }) {
  // The last line of an unfinished block may stop in the middle of a name.
  const shown = writing ? code.slice(0, code.lastIndexOf('\n') + 1) : code;
  const { data, drawable } = useMemo(() => parseArchitecture(shown), [shown]), [picked, setPicked] = useState<string>();
  const part = data.nodes.find(node => node.id === picked), name = (id: string) => data.nodes.find(node => node.id === id)?.label;
  const links = part ? data.edges.filter(edge => edge.from === part.id || edge.to === part.id) : [];
  if (!code.trim() && !writing) return null;
  if (!drawable) return writing ? <p className="live-text">Drawing…</p> : <div className="markdown-code"><CopyButton text={code} label="Copy code" /><pre><code>{code}</code></pre></div>;
  return <figure className="architecture-block" aria-label={data.title ?? 'Architecture'}>
    <div className="architecture-block-head"><strong dir="auto">{data.title ?? 'How it fits together'}</strong><CopyButton text={code} label="Copy as text" /></div>
    <ArchitectureView data={data} selectedId={part?.id} dimOthers onSelect={(id, cause) => { if (cause !== 'arrow') setPicked(old => old === id ? undefined : id); }} />
    {cut && !writing ? <p className="architecture-foot">The answer stopped here, so parts may be missing</p> : !part && !writing && data.edges.length > 0 && <p className="architecture-foot">Click a part to see what it talks to</p>}
    {part && <p className="architecture-about" role="status">
      <strong>{part.label}.</strong> {part.detail}
      {links.map(edge => <span key={`${edge.from} ${edge.to}`}><br />{edge.from === edge.to ? <>↻ itself</> : edge.from === part.id ? <>→ {name(edge.to)}</> : <>← {name(edge.from)}</>}{edge.label && `: ${edge.label}`}</span>)}
    </p>}
  </figure>;
}
