import { ProjectFiles } from "../../apps/web/src/files/ProjectFiles";
import "../../apps/web/src/styles.css";
import { mountProjectFilesFixture } from "./project-files-fixture-shell";

mountProjectFilesFixture(({ projectId, threadId, active }) => (
	<ProjectFiles
		base={`/api/projects/${projectId}`}
		query={`threadId=${threadId}`}
		active={active}
		fallback={<p>Project not connected</p>}
	/>
));
