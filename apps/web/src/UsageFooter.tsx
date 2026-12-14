import { useId } from 'react';
import { Activity, ArrowUpRight } from 'lucide-react';
import type { RuntimeUsage } from '../../../packages/contracts';
import { DockedSummary } from '../../../packages/ui-shell/SummaryDock';
import { usageCost, usageCount, usagePercent } from './usage-presentation';
import './usage-dialog.css';

export function UsageFooter({ usage, visible, open=true, threadId, onOpenUsage }: { usage?: RuntimeUsage; visible: boolean; open?: boolean; threadId?: string; onOpenUsage?: (threadId?: string) => void }) {
  const metricId = useId();
  if (!visible) return null;
  const inputCount = usageCount(usage?.inputTokens);
  const metric = inputCount === 'Not reported' ? inputCount : `${inputCount} input tokens`;
  const summary = <><Activity size={12} aria-hidden="true" /><span>{metric}</span></>;
  if (threadId && onOpenUsage) {
    return <section className="docked-summary summary-usage summary-usage-launcher" aria-label="Live usage" hidden={!open}>
      <button type="button" className="docked-summary-toggle summary-usage-open" aria-label="Open Usage details" aria-describedby={metricId} onClick={() => onOpenUsage(threadId)}>
        <strong>Live usage</strong>
        <span id={metricId} className="docked-summary-caption summary-usage-metric"><Activity size={12} aria-hidden="true" /><span>{metric}</span></span>
        <ArrowUpRight size={14} aria-hidden="true" />
      </button>
    </section>;
  }
  return <DockedSummary id="usage" open={open} title="Live usage" ariaLabel="Live usage" defaultCollapsed summary={summary}
    collapsedLabel="Inspect live usage" minimizeLabel="Minimize live usage" className="summary-usage">
    <section className="floating-usage-details" aria-label="Runtime usage details">
      {(!threadId || !onOpenUsage) && <dl><dt>Input tokens</dt><dd>{usageCount(usage?.inputTokens)}</dd><dt>Output tokens</dt><dd>{usageCount(usage?.outputTokens)}</dd>
        <dt>Reported cost</dt><dd>{usageCost(usage?.cost == null ? undefined : { amount: usage.cost })}</dd>
        <dt>Session limit</dt><dd>{usagePercent(usage?.sessionPercent)}</dd><dt>Weekly limit</dt><dd>{usagePercent(usage?.weeklyPercent)}</dd></dl>}
      {onOpenUsage && <button type="button" className="usage-open-details" onClick={() => onOpenUsage(threadId)}>Open Usage</button>}
    </section>
  </DockedSummary>;
}
