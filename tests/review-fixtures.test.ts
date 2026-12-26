import { describe, expect, it } from 'vitest';
import { assertCatalogCoverage, catalogSpec, EVERYDAY_REVIEW_DATA, faqSpec, migrationSpec } from '../scripts/review-fixtures';
import { CAPABILITIES, validateSurface } from '../packages/ui-catalog/index';
import {EVERYDAY_DATA_SCHEMAS} from '../packages/ui-catalog/everyday';

describe('recorded review fixture coverage', () => {
  it('covers every advertised catalog entry through one reusable renderer', () => {
    expect(assertCatalogCoverage(catalogSpec('pdf-resource', 'png-resource'))).toEqual(CAPABILITIES.map(item=>item.name).sort());
    expect(CAPABILITIES).toHaveLength(32);
  });
  it('covers a typed comparison', () => {
    expect(EVERYDAY_DATA_SCHEMAS.Comparison.parse(EVERYDAY_REVIEW_DATA.Comparison).options.map(item=>item.id)).toEqual(['starter','studio','team']);
  });
  it('admits all reference compositions without bespoke application routes', () => {
    for (const spec of [migrationSpec(), faqSpec([{ id: 'first', title: 'How does this work?' }, { id: 'next', parent: 'first', title: 'What follows?' }])]) expect(() => validateSurface(spec)).not.toThrow();
  });
  it('can add an unfamiliar differently nested question without changing existing ids', () => {
    const before = faqSpec([{ id: 'alpha', title: 'What is an eclipse?' }]);
    const after = faqSpec([{ id: 'alpha', title: 'What is an eclipse?' }, { id: 'beta', parent: 'alpha', title: 'When does the shadow arrive?' }]);
    expect(after.elements.alpha.props.stateKey).toBe(before.elements.alpha.props.stateKey);
    expect(after.elements.alpha.children).toEqual(['beta']); expect(() => validateSurface(after)).not.toThrow();
  });
  it('keeps protected task forms for notes without an automatic question footer', () => {
    const spec = faqSpec([{ id: 'first', title: 'How does this work?' }]);
    expect(spec.elements.root.children).toEqual(['history']);
    expect(spec.elements.ask).toBeUndefined();
    expect(spec.elements.question).toBeUndefined();
    const catalog = catalogSpec('pdf-resource', 'png-resource');
    expect(catalog.elements.form).toMatchObject({ type: 'Form', props: { actionId: 'inspect', submitLabel: 'Save choice', payloadFromState: { delivery: 'delivery', note: 'note' } } });
    expect(catalog.elements.input).toMatchObject({ type: 'Input', props: { stateKey: 'note', label: 'Review note', placeholder: 'Add a note' } });
  });
});
