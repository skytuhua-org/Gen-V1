import { useRef, useState } from 'react';
import type { CommandReceipt, Snapshot } from '../../../packages/contracts';
import type { SkillSummary } from '../../../packages/contracts/skills';
import type { UiPreferences } from '../../../packages/contracts/preferences';
import { Modal } from '../../../packages/ui-shell/Modal';
import { toast } from '../../../packages/ui-shell/Toast';
import { errorMessage } from '../../../packages/ui-shell/format-utils';
import { command } from './api';
import { settingsOperation } from './settings-operations';
import './skill-library.css';

type Act = (type: string, payload: Record<string, unknown>) => Promise<CommandReceipt>;
const failMessage = (cause: unknown) => errorMessage(cause, 'The skill could not be updated.');

/** Switch rendered inside Agent -> Advanced. */
export function LearningSwitch({
  enabled,
  supported,
  busy,
  onChange,
}: {
  enabled: boolean;
  supported: boolean;
  busy: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <section className="settings-row" data-setting-id="skill-learning-enabled">
      <div className="settings-row-copy">
        <h2>Learn from finished tasks</h2>
        <p>{supported ? 'Saves useful workflows after tasks finish.' : 'Unavailable.'}</p>
      </div>
      <div className="settings-row-control">
        <button
          type="button"
          role="switch"
          className="settings-switch"
          aria-label="Learn from finished tasks"
          aria-checked={enabled}
          disabled={busy || !supported}
          onClick={() => onChange(!enabled)}
        >
          <span/>
        </button>
      </div>
    </section>
  );
}

export function SkillLibrary({
  snapshot,
  refresh,
  busy,
}: {
  snapshot: Pick<Snapshot, 'skills' | 'skillProposals' | 'learning'>;
  preferences?: UiPreferences;
  update?: (patch: Partial<UiPreferences>) => Promise<void>;
  refresh: () => Promise<void>;
  busy: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<SkillSummary | null>(null);
  const owner = useRef(false);
  const skills = snapshot.skills ?? [];
  const proposals = (snapshot.skillProposals ?? []).filter(proposal => proposal.status === 'pending');
  const locked = busy || pending;

  const act: Act = async (type, payload) => {
    if (owner.current) throw Error('Wait for the current skill change to finish.');
    owner.current = true;
    setPending(true);
    setError('');
    try {
      return await settingsOperation(async () => {
        const receipt = await command(type, payload);
        await refresh();
        return receipt;
      });
    } finally {
      owner.current = false;
      setPending(false);
    }
  };

  const runConfirm = (type: string, payload: Record<string, unknown>, confirmation: string) =>
    void act(type, payload)
      .then(() => toast(confirmation))
      .catch(cause => setError(failMessage(cause)));

  const deleteSkill = (skill: SkillSummary) => {
    setConfirmDelete(null);
    runConfirm(
      'skill.manage',
      { operations: [{ action: 'delete', name: skill.name, baseRevision: skill.revision }] },
      `${skill.name} deleted.`,
    );
  };

  return (
    <section className="skill-library" aria-label="Skills">
      <div className="skill-library-head">
        <h2>Skills</h2>
      </div>
      {error && <p role="status" className="error-text">{error}</p>}
      {proposals.map(proposal => (
        <section className="settings-row skill-proposal-row" key={proposal.id}>
          <div className="settings-row-copy">
            <h3>Pending proposal: {proposal.targets.join(', ')}</h3>
          </div>
          <div className="settings-row-control skill-proposal-actions">
            <button
              type="button"
              className="secondary"
              disabled={locked}
              onClick={() => runConfirm('skill.decide', { proposalId: proposal.id, approve: true }, 'Proposal approved.')}
            >
              Approve
            </button>
            <button
              type="button"
              className="quiet"
              disabled={locked}
              onClick={() => runConfirm('skill.decide', { proposalId: proposal.id, approve: false }, 'Proposal declined.')}
            >
              Decline
            </button>
          </div>
        </section>
      ))}
      {!skills.length && <p className="settings-empty">No saved skills yet.</p>}
      {skills.map(skill => (
        <div className={`settings-row skill-row${skill.state === 'archived' ? ' is-archived' : ''}`} key={skill.name}>
          <div className="settings-row-copy">
            <h3>{skill.name}</h3>
            <p className="skill-description">{skill.description}</p>
          </div>
          <div className="settings-row-control skill-row-controls">
            {skill.state === 'archived' ? (
              <button
                type="button"
                className="secondary"
                disabled={locked}
                aria-label={`Restore ${skill.name}`}
                onClick={() => runConfirm(
                  'skill.manage',
                  { operations: [{ action: 'restore', name: skill.name, baseRevision: skill.revision }] },
                  `${skill.name} restored.`,
                )}
              >
                Restore
              </button>
            ) : (
              <>
                <button
                  type="button"
                  role="switch"
                  className="settings-switch"
                  aria-label={skill.name}
                  aria-checked={skill.enabled}
                  disabled={locked}
                  onClick={() => runConfirm(
                    'skill.flags',
                    { name: skill.name, baseRevision: skill.revision, enabled: !skill.enabled },
                    `${skill.name} ${skill.enabled ? 'turned off' : 'turned on'}.`,
                  )}
                >
                  <span/>
                </button>
                <button
                  type="button"
                  className="quiet skill-delete"
                  disabled={locked}
                  aria-label={`Delete ${skill.name}`}
                  onClick={() => setConfirmDelete(skill)}
                >
                  Delete
                </button>
              </>
            )}
          </div>
        </div>
      ))}
      <Modal
        open={confirmDelete !== null}
        title={confirmDelete ? `Delete ${confirmDelete.name}?` : 'Delete skill?'}
        onClose={() => setConfirmDelete(null)}
        className="dialog"
      >
        <p>This removes the skill from your list. You can restore it later.</p>
        <footer className="dialog-actions">
          <button type="button" className="quiet" onClick={() => setConfirmDelete(null)}>Cancel</button>
          <button
            type="button"
            className="primary"
            disabled={locked}
            onClick={() => { if (confirmDelete) deleteSkill(confirmDelete); }}
          >
            Delete
          </button>
        </footer>
      </Modal>
    </section>
  );
}
