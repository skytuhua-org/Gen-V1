import {ActionProvider, Renderer, VisibilityProvider} from '@json-render/react';
import {ArtifactElements, registry, Unsupported} from './registry';
import {ChoiceValidationProvider} from './task-context';

/** Catalog presentation only. State, actions, credentials and native ownership
 * are provided by its caller; this component never dispatches a host command. */
export function ArtifactPresentation({spec}: {spec:Parameters<typeof Renderer>[0]['spec']}) {
  return <ArtifactElements value={spec?.elements ?? {}}><VisibilityProvider><ActionProvider><ChoiceValidationProvider><Renderer spec={spec} registry={registry} fallback={Unsupported}/></ChoiceValidationProvider></ActionProvider></VisibilityProvider></ArtifactElements>;
}
