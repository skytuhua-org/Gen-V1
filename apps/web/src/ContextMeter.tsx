import { useCallback, useId, useRef, useState, useEffect, type CSSProperties } from 'react';
import { ChevronDown } from 'lucide-react';
import type { RuntimeUsage } from '../../../packages/contracts';
import { Popover } from '../../../packages/ui-shell/Popover';
import { isComposing } from '../../../packages/ui-shell/list-navigation';
import { workareaBoundary } from './popover-boundary';
import './context-inspector.css';

const contextFormatter = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const detailFormatter = new Intl.NumberFormat();
export const contextNumber = (tokens: number) => contextFormatter.format(tokens);
export const contextTokenCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
interface ContextCategoryReport { label: string; tokens: number; subitems?: { label: string; tokens: number }[] }
export type ContextUsage = Omit<RuntimeUsage, 'contextBreakdown'> & { contextBreakdown?: ContextCategoryReport[] };
const labels = ['System', 'Tools & MCP', 'Skills', 'Messages', 'Reserved', 'Free'] as const;
function categoryLabel(label: string) {
  if (/^(tools|mcp|tools & mcp)$/i.test(label)) return 'Tools & MCP';
  if (/^(messages|conversation)$/i.test(label)) return 'Messages';
  return labels.find(value => value.toLowerCase() === label.toLowerCase());
}

export function contextSegments(usage?: ContextUsage) {
  if (!contextTokenCount(usage?.contextTokens) || !contextTokenCount(usage.contextWindow) || usage.contextWindow === 0 || usage.contextTokens > usage.contextWindow) return null;
  const used = usage.contextTokens, total = usage.contextWindow, ratio = used / total * 100;
  const reported = Array.isArray(usage.contextBreakdown) ? usage.contextBreakdown : undefined;
  const mapped = reported?.every(item => item && typeof item === 'object') ? reported.map(item => ({ ...item, label: typeof item.label === 'string' ? categoryLabel(item.label.trim()) : undefined })) : undefined;
  const allocated = mapped?.filter(item => item.label !== 'Free' && item.label !== 'Reserved').reduce((sum, item) => sum + item.tokens, 0) ?? 0;
  const reserved = mapped?.find(item => item.label === 'Reserved')?.tokens ?? 0;
  const free = mapped?.find(item => item.label === 'Free')?.tokens;
  const valid = Boolean(mapped?.length && mapped.length <= 6 && new Set(mapped.map(item => item.label)).size === mapped.length &&
    mapped.every(item => item.label && contextTokenCount(item.tokens)) && allocated <= used && used + reserved + (free ?? 0) <= total);
  const categories = valid ? mapped!.map(item => ({ ...item, label: item.label!, width: item.tokens / total * 100,
    subitems: Array.isArray(item.subitems) && item.subitems.length <= 100 && item.subitems.every(child => child && typeof child.label === 'string' && child.label.trim() && contextTokenCount(child.tokens)) && item.subitems.reduce((sum, child) => sum + child.tokens, 0) <= item.tokens ? item.subitems : undefined,
  })).sort((a, b) => labels.indexOf(a.label) - labels.indexOf(b.label)) : [];
  return { used, total, ratio, free: valid ? free : undefined, categorized: valid,
    complete: valid && allocated === used && used + reserved + (free ?? 0) === total, categories };
}
function categoryColor(label: string) {
  return `var(--context-${label === 'Tools & MCP' ? 'tools' : label.toLowerCase()})`;
}

type ActiveCategory = { label: string; mode: 'preview' | 'committed' };

function Category({ item, total, id, open, committed, anyOpen, onPreview, onClearPreview, onToggle, onClose }: {
  item: ContextCategoryReport & { width: number }; total: number; id: string; open: boolean; committed: boolean; anyOpen: boolean;
  onPreview: (label: string) => void; onClearPreview: (label: string) => void; onToggle: (label: string) => void; onClose: () => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null), detail = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false), [focused, setFocused] = useState(false), [previewSuppressed, setPreviewSuppressed] = useState(false);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open && (hovered || focused)) setPreviewSuppressed(true);
    wasOpen.current = open;
  }, [open, hovered, focused]);
  useEffect(() => {
    if (open || committed || previewSuppressed || (!hovered && !focused)) return;
    const timer = setTimeout(() => onPreview(item.label), 120);
    return () => clearTimeout(timer);
  }, [open, committed, previewSuppressed, hovered, focused, onPreview, item.label]);
  return <div className="context-category-entry">
    <button ref={anchor} className="context-category-row" type="button" data-open={open || undefined}
      aria-expanded={committed} aria-controls={committed ? id : undefined} aria-describedby={open ? id : undefined}
      onPointerEnter={() => { setHovered(true); setPreviewSuppressed(false); }}
      onPointerLeave={() => { setHovered(false); if (!focused) onClearPreview(item.label); }}
      onFocus={() => { setFocused(true); setPreviewSuppressed(false); }}
      onBlur={() => { setFocused(false); if (!hovered) onClearPreview(item.label); }}
      onClick={() => onToggle(item.label)}
      onKeyDown={event => {
        if (isComposing(event)) return;
        if (event.key === 'Escape' && anyOpen) { event.preventDefault(); event.stopPropagation(); setPreviewSuppressed(true); onClose(); }
        if (open && (event.key === 'PageDown' || event.key === 'PageUp')) { event.preventDefault(); detail.current?.scrollBy({ top: event.key === 'PageDown' ? 100 : -100 }); }
      }}>
      <i aria-hidden="true" style={{ '--context-color': categoryColor(item.label) } as CSSProperties} /><span>{item.label}</span><strong>{contextNumber(item.tokens)}</strong><ChevronDown className="context-category-chevron" size={14} strokeWidth={2} aria-hidden="true" />
    </button>
    <Popover anchor={anchor} contentRef={detail} open={open} getBoundary={()=>workareaBoundary(anchor.current)} width={220} height={Math.min(360, 90 + (item.subitems?.length ?? (item.label === 'Reserved' ? 1 : 0)) * 28)}
      role="region" aria-label={`${item.label} context breakdown`} id={id} className="context-category-detail" data-popover-motion onDismiss={() => {}}>
      <strong>{item.label}</strong><span>{detailFormatter.format(item.tokens)} tokens · {(item.tokens / total * 100).toFixed(1)}%</span>
      <div className="context-subitems">{item.subitems?.map((child, index) => <div className="context-subitem" key={index}><span>{child.label}</span><span>{detailFormatter.format(child.tokens)}</span></div>)}</div>
      {item.label === 'Reserved' && !item.subitems?.length && <span>Capacity reserved by the runtime.</span>}
    </Popover>
  </div>;
}

export function ContextMeter({ usage, busy = false, accepted = false }: { usage?: ContextUsage; busy?: boolean; accepted?: boolean }) {
  const value = contextSegments(usage), id = useId();
  const [active, setActive] = useState<ActiveCategory>();
  const preview = useCallback((label: string) => setActive({ label, mode: 'preview' }), []);
  const clearPreview = useCallback((label: string) => setActive(current => current?.label === label && current.mode === 'preview' ? undefined : current), []);
  const toggle = useCallback((label: string) => setActive(current => current?.label === label && current.mode === 'committed' ? undefined : { label, mode: 'committed' }), []);
  const close = useCallback(() => setActive(undefined), []);
  if (!value) return <div className="context-meter"><div className="context-meter-unknown" role="img" aria-label="Context usage is not reported" /><p className="context-categories-note">Usage is not reported until the first response completes.</p></div>;
  return <div className={`context-meter${accepted ? ' context-measurement-accepted' : ''}`} role="group" aria-label="Reported context breakdown" aria-busy={busy}>
    <progress className="sr-only" aria-label="Context used" value={value.ratio} max={100} />
    <div className="context-segment-bar" aria-hidden="true">{value.categories.map(item => <i key={item.label} style={{ width: `${item.width}%`, '--context-color': categoryColor(item.label) } as CSSProperties} className="context-segment" />)}{busy && <span className="context-compaction-shimmer" />}</div>
    <div className="context-category-grid">{value.categories.map((item, index) => <Category key={item.label} item={item} total={value.total} id={`${id}-${index}`}
      open={active?.label === item.label} committed={active?.label === item.label && active.mode === 'committed'} anyOpen={Boolean(active)}
      onPreview={preview} onClearPreview={clearPreview} onToggle={toggle} onClose={close} />)}</div>
    {!value.categorized && <p className="context-categories-note">Category breakdown not reported</p>}
    {value.categorized && !value.complete && <p className="context-categories-note">Partial category breakdown</p>}
  </div>;
}
