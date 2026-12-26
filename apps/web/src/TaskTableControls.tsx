import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { cycleSort, tableView, type TableColumn, type TableSort } from './task-table-model';

export function useTableControls(sourceColumns: TableColumn[], rows: unknown[], takeOver: () => void, interactive: boolean) {
  const [sort, setSort] = useState<TableSort>(null);
  const [query, setQuery] = useState('');
  const [settledQuery, setSettledQuery] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const composing = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const keys = useMemo(() => sourceColumns.map(column => column.key), [sourceColumns]);
  const currentSort = interactive && sort && keys.includes(sort.key) ? sort : null;
  const activeQuery = interactive ? settledQuery : '';
  const view = useMemo(() => tableView(rows, sourceColumns, activeQuery, currentSort), [rows, sourceColumns, activeQuery, currentSort]);
  const announce = useCallback((message: string) => setAnnouncement(previous => previous === message ? `${message}\u00a0` : message), []);
  useEffect(() => {
    if (sort && !keys.includes(sort.key)) setSort(null);
  }, [keys, sort]);
  useEffect(() => {
    if (!interactive) return;
    const timer = setTimeout(() => announce(`${view.length} of ${rows.length} ${rows.length === 1 ? 'row' : 'rows'} shown.`), 180);
    return () => clearTimeout(timer);
  }, [interactive, view.length, rows.length, announce]);
  const clear = () => {
    takeOver();
    setQuery('');
    setSettledQuery('');
    input.current?.focus();
    announce(`${rows.length} of ${rows.length} ${rows.length === 1 ? 'row' : 'rows'} shown.`);
  };
  const headers = sourceColumns.map(column => {
    const key = column.key;
    const direction = currentSort?.key === key ? currentSort.direction : undefined;
    return <th scope="col" key={key} data-column-key={key} aria-sort={direction} className={column.type === 'number' ? 'number' : undefined}>
      {interactive ? <button type="button" className="task-table-sort" aria-label={`Sort ${column.label}`} onClick={() => { takeOver(); setSort(cycleSort(currentSort, key)); }}>
        <span>{column.label}</span>{direction && <span className="task-table-sort-arrow" aria-hidden="true">{direction === 'ascending' ? '↑' : '↓'}</span>}
      </button> : <span>{column.label}</span>}
    </th>;
  });
  // A short table can be read at a glance.
  const filter = interactive && (rows.length > 7 || query) ? <div className="task-table-filter"><label className="task-table-filter-field" data-active={Boolean(query.trim())}><Search size={12} aria-hidden="true" /><input ref={input} aria-label="Filter rows" placeholder="Filter rows" value={query} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={event => { composing.current = false; setSettledQuery(event.currentTarget.value); }} onChange={event => { takeOver(); setQuery(event.target.value); if (!composing.current) setSettledQuery(event.target.value); }} /></label>{query && <button type="button" className="task-table-clear" onClick={clear}>Clear</button>}</div> : null;
  const live = interactive ? <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</span> : null;
  return { columns: sourceColumns, view, headers, filter, live, clear };
}
