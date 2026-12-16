import {useMemo, type ReactNode} from 'react';
import {ActionProvider, Renderer, VisibilityProvider} from '@json-render/react';
import {IMAGE_COMPARE_SCHEMAS} from '../../../packages/ui-catalog/image-compare';
import {ArtifactElements, registry, Unsupported} from './registry';
import {ChoiceValidationProvider, ImageOriginalInspection} from './task-context';

type PresentationSpec = NonNullable<Parameters<typeof Renderer>[0]['spec']>;
type PresentationNode = PresentationSpec['elements'][string];
const passive = (node: PresentationNode) => Object.keys(node).every(key => ['type', 'props', 'children'].includes(key));
const onlyProps = (node: PresentationNode, allowed: string[]) => Object.keys(node.props).every(key => allowed.includes(key));

// Previously authored export workbenches put their original in a sibling disclosure.
// Move just that passive source into the workbench and keep its saved open state.
function imageExportPresentation(spec: PresentationSpec | null | undefined) {
  if (!spec) return;
  const {root, elements} = spec;
  const stack = elements[root];
  if (stack?.type !== 'Stack' || stack.children?.length !== 2 || !passive(stack) || !onlyProps(stack, ['gap'])) return;
  const [comparisonId, disclosureId] = stack.children;
  const comparison = elements[comparisonId], disclosure = elements[disclosureId];
  if (comparison?.type !== 'ImageCompare' || comparison.props.presentation !== 'export-workbench' ||
      comparison.children?.length !== 2 || !passive(comparison) || disclosure?.type !== 'Disclosure' ||
      disclosure.props.title !== 'Original image' || disclosure.children?.length !== 1 || !passive(disclosure) ||
      !onlyProps(disclosure, ['title', 'stateKey'])) return;
  const parsed = IMAGE_COMPARE_SCHEMAS.ImageCompare.safeParse(comparison.props);
  if (!parsed.success) return;
  const [parameters, feedback] = comparison.children.map(id => elements[id]);
  const {beforeResourceId, afterResourceId, stateKey: comparisonStateKey} = parsed.data;
  const {stateKey} = disclosure.props;
  if (parameters?.type !== 'ParameterControls' || feedback?.type !== 'ImageAnnotator' ||
      feedback.props.resourceId !== afterResourceId || typeof stateKey !== 'string' || !stateKey ||
      [comparisonStateKey, parameters.props.stateKey, feedback.props.stateKey].includes(stateKey)) return;
  const [sourceId] = disclosure.children;
  const source = elements[sourceId];
  if (source?.type !== 'Image' || source.children?.length || !passive(source) || !onlyProps(source, ['resourceId', 'alt']) ||
      source.props.resourceId !== beforeResourceId || source.props.alt !== 'Original source image') return;
  const presentation = {...spec, elements: {...elements, [root]: {...stack, children: [comparisonId]}}};
  const content = <Renderer spec={{...spec, root: sourceId}} registry={registry} fallback={Unsupported}/>;
  return {presentation, original: {stateKey, comparisonStateKey, resourceId: beforeResourceId, content}};
}

/** Catalog presentation only. State, actions, credentials and native ownership
 * are provided by its caller; this component never dispatches a host command. */
export function ArtifactPresentation({spec}: {spec:Parameters<typeof Renderer>[0]['spec']}) {
  const imageExport = useMemo(() => imageExportPresentation(spec), [spec]);
  return <ArtifactElements value={spec?.elements ?? {}}><VisibilityProvider><ActionProvider><ChoiceValidationProvider>
    <ImageOriginalInspection.Provider value={imageExport?.original ?? null}>
      <Renderer spec={imageExport?.presentation ?? spec} registry={registry} fallback={Unsupported}/>
    </ImageOriginalInspection.Provider>
  </ChoiceValidationProvider></ActionProvider></VisibilityProvider></ArtifactElements>;
}
export function ArtifactFrame({title,tools,children}: {title:string;tools?:ReactNode;children:ReactNode}) {
  return <section className="artifact artifact-width-standard artifact-frame-card" aria-label={title}><header className="artifact-header"><span className="artifact-title"><strong>{title}</strong></span>{Boolean(tools)&&<div className="artifact-tools">{tools}</div>}</header><div className="artifact-body"><div className="artifact-content">{children}</div></div></section>;
}
