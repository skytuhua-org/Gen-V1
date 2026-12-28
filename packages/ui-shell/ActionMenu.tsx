import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { Popover } from './Popover';
import { isComposing, useListNavigation } from './list-navigation';
import './controls.css';

export interface ActionMenuItem {
  id: string;
  label: string;
  accessibleLabel?: string;
  title?: string;
  description?: string;
  shortcut?: string;
  icon?: ReactNode;
  disabled?: boolean;
  checked?: boolean;
  /** Use radio-menu semantics for mutually exclusive choices. */
  radio?: boolean;
  /** Render the check in the leading icon slot instead of the trailing slot. */
  checkStart?: boolean;
  onSelect: () => void;
}
export interface ActionMenuProps {
  label: string;
  icon?: ReactNode;
  open: boolean;
  iconOnly?: boolean;
  onOpenChange: (open: boolean) => void;
  disabled?: boolean;
  items: readonly ActionMenuItem[];
  menuClassName?: string;
  triggerClassName?: string;
  title?: string;
  /** Optional tab index on the trigger button for roving-tabindex lists. */
  triggerTabIndex?: number;
  menuWidth?: number;
  /** Which side of the trigger the menu lines up with; the end by default. */
  align?: 'start' | 'end';
  menuHeight?: number;
  /** Shares the visible trigger with other popovers; with hideTrigger it is the anchor of a context menu. */
  anchorRef?: RefObject<HTMLElement | null>;
  hideTrigger?: boolean;
  getAnchorRect?: () => { left: number; right: number; top: number; bottom: number };
}

export function ActionMenu({ label, icon, iconOnly, open, onOpenChange, disabled, items, menuClassName, triggerClassName, title, triggerTabIndex, menuWidth = 280, align, menuHeight, anchorRef, hideTrigger = false, getAnchorRect }: ActionMenuProps) {
  const ownAnchor = useRef<HTMLButtonElement>(null), anchor = anchorRef ?? ownAnchor, content = useRef<HTMLDivElement>(null);
  const id = useId(), start = useRef(false);
  const [fieldsetDisabled, setFieldsetDisabled] = useState(false);
  const effectivelyDisabled = Boolean(disabled || fieldsetDisabled);
  const restoreAfterAction = useRef(false);
  useLayoutEffect(() => {
    if (open || effectivelyDisabled || !restoreAfterAction.current) return;
    restoreAfterAction.current = false;
    // An async action can disable the trigger and drop its focus to the body.
    const button = anchor.current;
    if (button && button.ownerDocument.activeElement === button.ownerDocument.body) button.focus();
  }, [open, effectivelyDisabled]);
  const changeOpen = useRef(onOpenChange); changeOpen.current = onOpenChange;
  useEffect(() => {
    const update = () => {
      const blocked = Boolean(anchor.current?.matches(':disabled'));
      setFieldsetDisabled(blocked);
      if (blocked) changeOpen.current(false);
    };
    const observer = new MutationObserver(update);
    for (let owner = anchor.current?.parentElement; owner; owner = owner.parentElement) {
      if (owner instanceof HTMLFieldSetElement) observer.observe(owner, { attributes: true, attributeFilter: ['disabled'] });
    }
    update(); return () => observer.disconnect();
  }, [disabled]);
  const close = () => { onOpenChange(false); anchor.current?.focus(); };
  const choose = (index: number) => {
    if (disabled || anchor.current?.matches(':disabled')) { onOpenChange(false); return; }
    if (items[index]?.disabled) return;
    restoreAfterAction.current = true;
    close(); items[index]?.onSelect();
  };
  const navigation = useListNavigation(items, choose, close, {focusDisabled: true});
  // Tall touch rows seldom fit above or below the button, so a long menu stands beside it.
  const touch = typeof document !== 'undefined' && document.documentElement.dataset.density === 'touch', row = touch ? 48 : 36;
  return <>
    {!hideTrigger&&<button ref={anchor as RefObject<HTMLButtonElement | null>} type="button" className={`ui-action-trigger${triggerClassName ? ' ' + triggerClassName : ''}`} disabled={disabled} tabIndex={triggerTabIndex} aria-label={iconOnly ? label : undefined} title={title}
      aria-haspopup="menu" aria-expanded={open && !effectivelyDisabled} aria-controls={open && !effectivelyDisabled ? id : undefined}
      onClick={() => { start.current = false; navigation.reset(); onOpenChange(!open); }}
      onKeyDown={event => {
        if (isComposing(event) || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault(); start.current = event.key === 'ArrowUp'; navigation.reset();
          if (open) navigation.focus(navigation.edge(start.current)); else onOpenChange(true);
        }
      }}>{icon}{!iconOnly && <>{label}<ChevronDown size={12} aria-hidden="true" /></>}</button>}
    <Popover anchor={anchor} getAnchorRect={getAnchorRect} contentRef={content} open={open && !effectivelyDisabled} width={menuWidth} height={menuHeight ?? Math.min(560, items.reduce((height, item) => height + (item.disabled && item.title ? 72 : row), 26))} contentSized preferredSide={touch && items.length > 6 ? 'right' : 'below'} align={align}
      id={id} role="menu" aria-label={label} tabIndex={-1} className={`ui-control-popup${menuClassName ? ' ' + menuClassName : ''}`} data-popover-motion
      onDismiss={() => onOpenChange(false)} onKeyDown={navigation.onKeyDown}
      onReady={() => { content.current?.focus(); navigation.focus(navigation.edge(start.current)); }}>
      {items.map((item, index) => {
        const reason = item.disabled && item.title && item.title !== item.label ? item.title : undefined;
        const reasonId = reason ? id + '-reason-' + index : undefined;
        const descriptionId = item.description ? id + '-description-' + index : undefined;
        const describedBy = [reasonId, descriptionId].filter(Boolean).join(' ') || undefined;
        return <button key={item.id} ref={node => { navigation.rows.current[index] = node; }}
          type="button" tabIndex={-1} role={item.checked === undefined ? 'menuitem' : item.radio ? 'menuitemradio' : 'menuitemcheckbox'}
          aria-checked={item.checked} aria-label={item.accessibleLabel ?? (item.description ? item.label : undefined)} aria-describedby={describedBy} title={item.title} aria-disabled={item.disabled || undefined}
          className="ui-control-option" onFocus={() => navigation.onFocus(index)} onClick={() => choose(index)}>
          {item.checkStart && item.checked !== undefined ? <Check size={14} aria-hidden="true" style={{ visibility: item.checked ? 'visible' : 'hidden' }} /> : item.icon}<span><span className="ui-control-label">{item.label}</span>{item.description && <small id={descriptionId} className="ui-control-description">{item.description}</small>}{reason && <small id={reasonId} className="ui-control-reason" aria-hidden="true">{reason}</small>}</span>
          {item.shortcut && <kbd className="ui-control-shortcut" aria-hidden="true">{item.shortcut}</kbd>}
          {item.checked !== undefined && !item.checkStart && <Check size={14} aria-hidden="true" style={{ visibility: item.checked ? 'visible' : 'hidden' }} />}
        </button>;
      })}
    </Popover>
  </>;
}
