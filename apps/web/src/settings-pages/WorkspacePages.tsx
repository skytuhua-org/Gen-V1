import type { ReactNode } from 'react';
import { version } from '../../../../package.json';
import type { UiPreferences } from '../../../../packages/contracts/preferences';
import { command } from '../api';
import { useDesktop } from '../desktop-context';
import { HookSettings } from '../HookSettings';
import { IntegrationSettings } from '../IntegrationSettings';
import { McpServerSettings } from '../McpServerSettings';
import { PersonalInstructionsCard } from '../PersonalInstructionsCard';
import { SettingsTransfer } from '../SettingsTransfer';
import { SkillLibrary } from '../SkillLibrary';
import { UpdateControl } from '../UpdateControl';
import type { SettingsData } from '../settings-data';
import { settingsOperation } from '../settings-operations';
import { GrantResources } from '../GrantResources';
import {
  PREFERENCE_ROWS,
  PreferenceControl,
  SettingsRow,
  SettingsSection,
  rowTitle,
} from '../settings-controls';

export function ToolsPage({
  data,
  preferences,
  update,
  guardedRefresh,
  busy,
}: {
  data: SettingsData;
  preferences: UiPreferences;
  update: (value: Partial<UiPreferences>) => Promise<void>;
  guardedRefresh: () => Promise<void>;
  busy: boolean;
}) {
  const unsupported = data.learning?.supported === false;
  return (
    <>
      <div data-setting-id="mcp-servers">
        <McpServerSettings />
      </div>
      <div data-setting-id="harness-integrations">
        <IntegrationSettings />
      </div>
      <div data-setting-id="harness-skills">
        <SkillLibrary snapshot={data} refresh={guardedRefresh} busy={busy} />
      </div>
      <SettingsSection title="Skill learning">
        <SettingsRow
          id="skill-learning-enabled"
          title={rowTitle('skill-learning-enabled')}
          description={unsupported ? 'Unavailable on this host.' : PREFERENCE_ROWS['skill-learning-enabled']!.description}
          control={
            <PreferenceControl
              item={{ id: 'skill-learning-enabled', title: rowTitle('skill-learning-enabled') }}
              preferences={preferences}
              update={update}
              busy={busy}
              disabled={unsupported}
            />
          }
        />
      </SettingsSection>
    </>
  );
}

export function InstructionsPage({
  preferences,
  update,
}: {
  preferences: UiPreferences;
  update: (value: Partial<UiPreferences>) => Promise<void>;
}) {
  const desktop = useDesktop();
  return (
    <>
      <PersonalInstructionsCard
        enabled={preferences.personalInstructionsEnabled}
        update={patch => void update(patch)}
        desktop={desktop?.bridge}
      />
      <SettingsSection title="Hooks" description="Run your own commands when the agent takes an action.">
        <HookSettings />
      </SettingsSection>
    </>
  );
}

export function ProjectsPage({
  data,
  busy,
  setBusy,
  setError,
  guardedRefresh,
  addResource,
}: {
  data: SettingsData;
  busy: boolean;
  setBusy: (value: boolean) => void;
  setError: (message: string) => void;
  guardedRefresh: () => Promise<void>;
  addResource: () => void;
}) {
  return (
    <SettingsSection title="Folders and files" description="Folders and files the agent is allowed to access.">
      <SettingsRow
        id="project-overview"
        title="Connected folders and files"
        description={data.resources.length ? `${data.resources.length} ${data.resources.length === 1 ? 'grant' : 'grants'} active.` : 'No folders or files connected yet.'}
        control={
          <button type="button" className="secondary" onClick={addResource}>
            Add
          </button>
        }
      />
      {data.resources.length > 0 && (
        <GrantResources
          resources={data.resources}
          busy={busy}
          setBusy={setBusy}
          setError={setError}
          refresh={guardedRefresh}
        />
      )}
    </SettingsSection>
  );
}

export function ArchivedPage({
  data,
  busy,
  setBusy,
  setError,
  guardedRefresh,
}: {
  data: SettingsData;
  busy: boolean;
  setBusy: (value: boolean) => void;
  setError: (message: string) => void;
  guardedRefresh: () => Promise<void>;
}) {
  const total = data.counts.archivedThreads;
  return (
    <SettingsSection
      title="Archived threads"
      id="archive"
      description="Restore a thread to bring it back to the sidebar."
      action={<span className="settings-state">{total > 0 ? `${total} archived` : 'None'}</span>}
    >
      {total === 0 ? (
        <div className="settings-row">
          <div className="settings-row-copy">
            <p>No archived threads yet.</p>
          </div>
        </div>
      ) : (
        <div className="settings-records">
          {total !== data.archivedThreads.length ? (
            <p className="settings-empty">Showing {data.archivedThreads.length} of {total} archived threads.</p>
          ) : null}
          {data.archivedThreads.length ? (
            data.archivedThreads.map(thread => (
              <div className="settings-row" key={thread.id}>
                <div className="settings-row-copy">
                  <h3>{thread.title}</h3>
                  {thread.projectName ? <p>{thread.projectName}</p> : null}
                </div>
                <div className="settings-row-control">
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => {
                      setBusy(true);
                      void settingsOperation(() => command('thread.restore', {}, thread.id).then(guardedRefresh))
                        .catch(cause => setError(String(cause)))
                        .finally(() => setBusy(false));
                    }}
                  >
                    Restore
                  </button>
                </div>
              </div>
            ))
          ) : (
            <div className="settings-empty-card">
              <p>No archived threads are available here.</p>
            </div>
          )}
        </div>
      )}
    </SettingsSection>
  );
}

export function AboutPage({
  data,
  preferences,
  persist,
}: {
  data: SettingsData;
  preferences: UiPreferences;
  persist: (payload: Record<string, unknown>) => Promise<boolean>;
}): ReactNode {
  const desktop = useDesktop();
  return (
    <>
      <SettingsSection title="App">
        <div className="settings-row" data-setting-id="app-version">
          <div className="settings-row-copy">
            <h3>Version</h3>
            <p>Installed build of Gen V1.</p>
          </div>
          <div className="settings-row-control">
            <span className="settings-state">{version} · {desktop ? 'Windows app' : 'Browser'}</span>
          </div>
        </div>
        <UpdateControl />
      </SettingsSection>

      <SettingsSection title="Backup">
        <div className="settings-row" data-setting-id="settings-transfer">
          <SettingsTransfer theme={data.settings.theme} preferences={preferences} persist={persist} />
        </div>
      </SettingsSection>

      <SettingsSection title="Licenses">
        <SettingsRow
          id="open-source-notices"
          title="Open-source notices"
          description="Gen V1 includes open-source software. The licenses are in THIRD_PARTY_NOTICES.md in the app folder."
        />
      </SettingsSection>
    </>
  );
}
