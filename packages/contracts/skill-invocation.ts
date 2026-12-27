import {skillReferenceSchema} from './skill-catalog.ts';

/** Data only: a reference names a skill; the host reads and checks it when the message is sent. */
export const boundSkillReferenceSchema = skillReferenceSchema.refine(ref => ref.scope.kind === 'personal');
