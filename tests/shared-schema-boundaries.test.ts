import { describe, expect, it } from 'vitest';
import { PlanningQuestionSchema } from '../packages/contracts/planning-question.ts';
import { IMAGE_COMPARE_SCHEMAS } from '../packages/ui-catalog/image-compare.ts';

const option = (id: string, extra: Record<string, unknown> = {}) => ({ id, label: 'Label ' + id, ...extra });

describe('PlanningQuestionSchema', () => {
  it('accepts a minimal question with one option', () => {
    const value = { options: [option('a')] };
    expect(PlanningQuestionSchema.parse(value)).toEqual(value);
  });
  it('accepts the maximum of 12 options and rejects 13', () => {
    const options = Array.from({ length: 12 }, (_, i) => option('o' + i));
    expect(PlanningQuestionSchema.parse({ options })).toHaveProperty('options');
    options.push(option('o12'));
    expect(PlanningQuestionSchema.safeParse({ options }).success).toBe(false);
  });
  it('rejects duplicate option IDs', () => {
    expect(PlanningQuestionSchema.safeParse({ options: [option('x'), option('x')] }).success).toBe(false);
  });
  it('enforces option ID character and length rules', () => {
    expect(PlanningQuestionSchema.safeParse({ options: [option('ok-1.a:b_c')] }).success).toBe(true);
    for (const id of ['', ' has-space', '-leading', 'with space', 'x'.repeat(161), 'bad/char', '.leading', ':leading']) {
      expect(PlanningQuestionSchema.safeParse({ options: [option(id)] }).success).toBe(false);
    }
  });
  it('rejects an empty or whitespace-only label and labels over 160 chars', () => {
    expect(PlanningQuestionSchema.safeParse({ options: [option('a', { label: ' ' })] }).success).toBe(false);
    expect(PlanningQuestionSchema.safeParse({ options: [option('a', { label: 'x'.repeat(161) })] }).success).toBe(false);
  });
  it('bounds descriptions and explanations', () => {
    expect(PlanningQuestionSchema.safeParse({ options: [option('a', { description: 'x'.repeat(500) })] }).success).toBe(true);
    expect(PlanningQuestionSchema.safeParse({ options: [option('a', { description: 'x'.repeat(501) })] }).success).toBe(false);
    expect(PlanningQuestionSchema.safeParse({ options: [option('a', { explanation: 'x'.repeat(4001) })] }).success).toBe(false);
  });
  it('requires each example to carry text or a granted resource ID', () => {
    expect(PlanningQuestionSchema.safeParse({ options: [option('a', { examples: [{ text: 'show this' }] })] }).success).toBe(true);
    expect(PlanningQuestionSchema.safeParse({ options: [option('a', { examples: [{ resourceId: 'img-1' }] })] }).success).toBe(true);
    expect(PlanningQuestionSchema.safeParse({ options: [option('a', { examples: [{ alt: 'nothing usable' }] })] }).success).toBe(false);
    expect(PlanningQuestionSchema.safeParse({ options: [option('a', { examples: [{}] })] }).success).toBe(false);
  });
  it('rejects example resource IDs that are paths or URLs', () => {
    for (const resourceId of ['../escape', 'a/b', 'https://x', '.', '..', 'has space', 'with?query']) {
      expect(PlanningQuestionSchema.safeParse({ options: [option('a', { examples: [{ resourceId }] })] }).success).toBe(false);
    }
  });
  it('limits examples to four per option', () => {
    const examples = Array.from({ length: 4 }, (_, i) => ({ text: 'e' + i }));
    expect(PlanningQuestionSchema.safeParse({ options: [option('a', { examples })] }).success).toBe(true);
    examples.push({ text: 'e4' });
    expect(PlanningQuestionSchema.safeParse({ options: [option('a', { examples })] }).success).toBe(false);
  });
  it('rejects extra keys at every level', () => {
    expect(PlanningQuestionSchema.safeParse({ options: [option('a')], extra: 1 }).success).toBe(false);
    expect(PlanningQuestionSchema.safeParse({ options: [option('a', { extra: 1 })] }).success).toBe(false);
    expect(PlanningQuestionSchema.safeParse({ options: [option('a', { examples: [{ text: 't', extra: 1 }] })] }).success).toBe(false);
  });
  it('defaults allowCustom to absent and accepts it', () => {
    expect(PlanningQuestionSchema.parse({ options: [option('a')] })).not.toHaveProperty('allowCustom');
    expect(PlanningQuestionSchema.parse({ options: [option('a')], allowCustom: true }).allowCustom).toBe(true);
  });
});

const resourceId = 'img-res-1';
const compare = (extra: Record<string, unknown> = {}) => ({ beforeResourceId: resourceId, afterResourceId: 'img-res-2', stateKey: 'compare1', ...extra });

describe('IMAGE_COMPARE_SCHEMAS', () => {
  it('accepts a minimal comparison', () => {
    expect(IMAGE_COMPARE_SCHEMAS.ImageCompare.parse(compare())).toMatchObject({ stateKey: 'compare1' });
  });
  it('rejects path-like or URL-like resource IDs', () => {
    for (const bad of ['a/b', 'a\\b', 'x?y', 'x#y', 'x y', '.', '..', '', 'x'.repeat(201)]) {
      expect(IMAGE_COMPARE_SCHEMAS.ImageCompare.safeParse(compare({ beforeResourceId: bad })).success).toBe(false);
    }
  });
  it('enforces identifier rules on stateKey', () => {
    for (const key of ['_ok', 'K9-x_y', 'a'.repeat(128)]) {
      expect(IMAGE_COMPARE_SCHEMAS.ImageCompare.safeParse(compare({ stateKey: key })).success).toBe(true);
    }
    for (const key of ['9starts-digit', 'has space', 'has.dot', '', 'a'.repeat(129), '__proto__', 'prototype', 'constructor']) {
      expect(IMAGE_COMPARE_SCHEMAS.ImageCompare.safeParse(compare({ stateKey: key })).success).toBe(false);
    }
  });
  it('bounds optional labels and title', () => {
    expect(IMAGE_COMPARE_SCHEMAS.ImageCompare.safeParse(compare({ beforeLabel: 'x'.repeat(121) })).success).toBe(false);
    expect(IMAGE_COMPARE_SCHEMAS.ImageCompare.safeParse(compare({ beforeLabel: '' })).success).toBe(false);
    expect(IMAGE_COMPARE_SCHEMAS.ImageCompare.safeParse(compare({ title: 'x'.repeat(300) })).success).toBe(true);
    expect(IMAGE_COMPARE_SCHEMAS.ImageCompare.safeParse(compare({ title: 'x'.repeat(301) })).success).toBe(false);
    expect(IMAGE_COMPARE_SCHEMAS.ImageCompare.safeParse(compare({ unknown: 1 })).success).toBe(false);
  });
});
