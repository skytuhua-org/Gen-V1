import { expect, test } from 'vitest';
import { INTERACTION_SCHEMAS } from '../packages/ui-catalog/interactions';
import { IMAGE_COMPARE_SCHEMAS } from '../packages/ui-catalog/image-compare';
import { WORKFLOW_SCHEMAS } from '../packages/ui-catalog/workflow';

test.each(['passages', 'patch-notes'])('admits ReviewQueue %s with an unchanged local draft contract', presentation => {
  const boundProps = { dataBinding: 'review', stateKey: 'decisions', actionId: 'submitReview' };
  expect(INTERACTION_SCHEMAS.ReviewQueue.safeParse({ ...boundProps, presentation }).success).toBe(true);
  expect(INTERACTION_SCHEMAS.ReviewQueue.parse(boundProps)).toEqual(boundProps);
});

test('admits image export workbench only as an explicit image comparison presentation', () => {
  const sources = { beforeResourceId: 'before', afterResourceId: 'after', stateKey: 'comparison' };
  expect(IMAGE_COMPARE_SCHEMAS.ImageCompare.safeParse({ ...sources, presentation: 'export-workbench' }).success).toBe(true);
  expect(IMAGE_COMPARE_SCHEMAS.ImageCompare.safeParse({ ...sources, presentation: 'auto' }).success).toBe(false);
});

test('admits a document field rail over the existing keyed Steps state', () => {
  const props = {
    stateKey: 'activeField',
    presentation: 'field-rail',
    steps: [{ key: 'Email', label: 'Notices', valueStateKey: 'notices' }, { key: 'review', label: 'Review' }],
  };
  expect(WORKFLOW_SCHEMAS.Steps.safeParse(props).success).toBe(true);
  expect(WORKFLOW_SCHEMAS.Steps.safeParse({ ...props, steps: [{ ...props.steps[0], valueStateKey: '__proto__' }] }).success).toBe(false);
});
