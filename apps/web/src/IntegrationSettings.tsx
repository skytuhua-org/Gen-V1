import { useEffect, useState } from 'react';
import { integrationInventoryResponseSchema, integrationStatusSchema, type IntegrationStatus } from '../../../packages/contracts/integrations.ts';
import { errorMessage } from '../../../packages/ui-shell/format-utils';
import { getJson, postJson } from './api';
import { integrationPlainError, inventoryPlainError } from './integration-errors';
import { checkedResponse } from './response-validation';
import { settingsOperation } from './settings-operations';

export function IntegrationSettings() {
  const [items, setItems] = useState<IntegrationStatus[]>([]);
  const [error, setError] = useState('');
  const [inventoryError, setInventoryError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = () =>
    getJson<unknown>('/api/integrations')
      .then(value => checkedResponse(integrationInventoryResponseSchema, value, 'The integration list is invalid.'))
      .then(value => { setItems(value.integrations); setInventoryError(''); });

  const reload = () => {
    setInventoryError('');
    setError('');
    setLoading(true);
    void load()
      .catch(cause => setInventoryError(errorMessage(cause, 'Could not load integrations.')))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    let alive = true;
    getJson<unknown>('/api/integrations')
      .then(value => checkedResponse(integrationInventoryResponseSchema, value, 'The integration list is invalid.'))
      .then(value => { if (alive) setItems(value.integrations); })
      .catch(cause => { if (alive) setInventoryError(errorMessage(cause, 'Could not load integrations.')); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  const toggle = (item: IntegrationStatus) => {
    setBusy(item.id);
    setError('');
    void settingsOperation(() =>
      postJson<unknown>(`/api/integrations/${encodeURIComponent(item.id)}/commands`, {
        id: crypto.randomUUID(),
        type: item.enabled ? 'disable' : 'enable',
        payload: {},
      })
        .then(value => checkedResponse(integrationStatusSchema, value, 'The integration response is invalid.'))
        .then(load),
    )
      .catch(cause => setError(errorMessage(cause, 'Could not update integration.')))
      .finally(() => setBusy(null));
  };

  return (
    <section className="integration-settings" aria-label="Integrations">
      <div className="skill-library-head">
        <h2>Integrations</h2>
      </div>
      {loading && <p role="status" className="muted">Loading integrations…</p>}
      {error && <p role="status" className="error-text">{error}</p>}
      {inventoryError && (
        <div className="settings-row integration-error" role="status">
          <div className="settings-row-copy">
            <p className="error-text">{inventoryPlainError(inventoryError)}</p>
          </div>
          <div className="settings-row-control">
            <button type="button" className="secondary" onClick={reload}>Retry</button>
          </div>
        </div>
      )}
      {!loading && !inventoryError && items.length === 0 && (
        <p className="settings-empty">No integrations available.</p>
      )}
      {items.map(item => (
        <section className="settings-row" key={item.id}>
          <div className="settings-row-copy">
            <h3>{item.name}</h3>
            {item.error && (
              <p className="error-text">
                {integrationPlainError(item.error, item.name)}{' '}
                <button type="button" className="quiet" onClick={reload}>Retry</button>
              </p>
            )}
          </div>
          <div className="settings-row-control">
            <button
              type="button"
              className="settings-switch"
              role="switch"
              aria-label={item.name}
              aria-checked={item.enabled}
              disabled={busy === item.id || !item.installed}
              onClick={() => toggle(item)}
            >
              <span/>
            </button>
          </div>
        </section>
      ))}
    </section>
  );
}
