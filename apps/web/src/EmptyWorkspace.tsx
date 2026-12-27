export function EmptyWorkspace({
  needsSetup,
  projectName,
  groupName,
  onConnect,
  onProject,
}: {
  needsSetup: boolean;
  projectName?: string;
  /** The group this chat is in, or joins with its first message. */
  groupName?: string;
  onConnect: () => void;
  onProject: () => void;
}) {
  return (
    <section className="empty-state empty-workspace" aria-label="Start a conversation">
      <h1>
        {projectName ? (
          <>
            What should we build in{' '}
            <button type="button" className="empty-project-step" onClick={onProject}>
              {projectName}
            </button>{'?'}
          </>
        ) : (
          'What should we build?'
        )}
      </h1>
      {groupName && <p className="empty-group">In the group {groupName}</p>}
      {needsSetup && (
        <div className="empty-workspace-actions">
          <button type="button" className="primary" onClick={onConnect}>
            Connect a model
          </button>
        </div>
      )}
    </section>
  );
}
