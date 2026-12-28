import type { DragEvent } from 'react';
import { Columns2, MessageSquare } from 'lucide-react';
import { DOCK_STRIP_HEIGHT } from '../../../packages/desktop-contract/index';
import './dock-zones.css';

/** Where a dragged chat lands: in place of the open one, or beside it. */
export type DockZone = 'main' | 'beside';

/** A chat that is dragged by its row or its title. */
export interface ChatDrag { start: (id: string, event: DragEvent) => void; end: (id: string, event: DragEvent) => void }

export function dockZoneAt(x: number, y: number, area: Pick<DOMRect, 'left' | 'width'>, beside: boolean): DockZone | null {
  if (y < 0 || y > DOCK_STRIP_HEIGHT || x < area.left || x > area.left + area.width) return null;
  return beside && x > area.left + area.width / 2 ? 'beside' : 'main';
}

/** The strip along the top that takes a dragged chat, like the tab strip of a browser. */
export function DockZones({ zone, beside, over, drop }: { zone: DockZone | null; beside: boolean; over: (event: DragEvent) => void; drop: (event: DragEvent) => void }) {
  return <div className="dock-zones" style={{ height: DOCK_STRIP_HEIGHT }} aria-hidden="true"
    onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; over(event); }}
    onDrop={event => { event.preventDefault(); drop(event); }}>
    <span data-active={zone === 'main' || undefined}><MessageSquare size={15} />Open here</span>
    {beside && <span data-active={zone === 'beside' || undefined}><Columns2 size={15} />Open beside</span>}
  </div>;
}
