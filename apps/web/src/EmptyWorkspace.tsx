export function EmptyWorkspace({
  working,
  needsSetup,
  projectName,
  onConnect,
  onProject,
  onAddProject,
}: {
  working: boolean;
  needsSetup: boolean;
  projectName?: string;
  onConnect: () => void;
  onProject: () => void;
  onAddProject: () => void;
}) {
  return (
    <section className="empty-state empty-workspace" aria-label={working ? 'Run in progress' : 'Start a conversation'}>
      {working ? (
        <>
          <h1>Run in progress</h1>
          <p>The transcript will appear here as the agent works.</p>
        </>
      ) : (
        <>
          <h1>
            {projectName ? (
              <>
                What should we build in{' '}
                <button type="button" className="empty-project-step" onClick={onProject}>
                  {projectName}
                </button>
                ?
              </>
            ) : (
              'What should we build?'
            )}
          </h1>
          {(!projectName || needsSetup) && (
            <div className="empty-workspace-actions">
              {!projectName && (
                <button type="button" className="secondary" onClick={onAddProject}>
                  Add project
                </button>
              )}
              {needsSetup && (
                <button type="button" className="primary" onClick={onConnect}>
                  Connect a model
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
