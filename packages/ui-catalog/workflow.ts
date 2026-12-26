import { z } from 'zod';

const key = z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_-]{0,127}$/).refine(value => !['__proto__', 'prototype', 'constructor'].includes(value));
const label = z.string().min(1).max(500);
const detail = z.string().max(2_000).optional();
const nodeId = z.string().min(1).max(200).regex(/^[^\s\u0000-\u001f]+$/);
const workflowStatus = z.enum(['neutral', 'pending', 'running', 'success', 'error', 'merged']);
export const payloadFromState = z.record(key, key).refine(map => Object.keys(map).length <= 40, 'Map at most 40 saved fields').optional();
export const disclosureData = z.strictObject({ status: z.enum(['idle', 'pending', 'ready', 'error']), answer: z.string().max(100_000).optional(), error: z.string().max(2_000).optional(), followupsPending: z.boolean().optional() });
export const tableChangesData = z.strictObject({
  revision: z.number().int().nonnegative().optional(), activeRowId: nodeId.optional(),
  rows: z.array(z.strictObject({ id: nodeId, status: z.enum(['added', 'updated', 'removed']).optional(), cells: z.array(z.strictObject({ key, status: z.enum(['added', 'updated', 'removed']).optional(), before: z.union([z.string().max(2_000), z.number().finite(), z.boolean(), z.null()]).optional(), detail })).max(40).optional() })).max(2_000),
}).refine(data => new Set(data.rows.map(row => row.id)).size === data.rows.length, 'Changed row identities must be unique');
export const tabStateData = z.strictObject({
  title: z.string().max(300).optional(), detail: z.string().max(500).optional(), status: workflowStatus.optional(),
  items: z.array(z.strictObject({ label: z.string().max(500), status: workflowStatus.optional(), detail: z.string().max(500).optional(), code: z.string().max(2_000).optional() })).max(20),
  footer: z.strictObject({ label: z.string().max(200), detail: z.string().max(500).optional(), code: z.string().max(2_000).optional() }).optional(),
});
export const statusData = z.strictObject({ status: workflowStatus, label, detail });
export const operationStatusData = z.object({
  operationId: z.string().min(1).max(200), status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']),
  kind: z.string().max(200).optional(), description: z.string().max(10_000).optional(),
  approved: z.boolean().optional(), result: z.unknown().optional(), error: z.string().nullable().optional(),
  message: z.string().optional(), progress: z.object({ message: z.string().optional() }).passthrough().optional(),
}).passthrough();
export const WORKFLOW_SCHEMAS = {
  ChoiceList: z.strictObject({ stateKey: key, label, options: z.array(z.strictObject({ value: key.or(z.string().min(1).max(500)), label, description: detail, detail, disabled: z.boolean().optional() })).min(1).max(50).refine(options => new Set(options.map(option => option.value)).size === options.length, 'Choice values must be unique'), custom: z.strictObject({ label, placeholder: z.string().max(500).optional(), inputType: z.enum(['text', 'email']).optional() }).optional(), required: z.boolean().optional(), disabled: z.boolean().optional() }),
  Steps: z.strictObject({ stateKey: key, steps: z.array(z.strictObject({ key, label, description: detail })).min(1).max(12).refine(steps => new Set(steps.map(step => step.key)).size === steps.length, 'Step keys must be unique'), defaultStep: key.optional() }).refine(props => !props.defaultStep || props.steps.some(step => step.key === props.defaultStep), 'defaultStep must reference a stable step key'),
  Status: z.strictObject({ label: label.optional(), detail, status: workflowStatus.optional(), dataBinding: key.optional(), presentation: z.enum(['inline', 'receipt']).optional() }).refine(props => Boolean(props.dataBinding) || Boolean(props.label && props.status), 'Provide a source binding or an explicit status and label'),
};
export const WORKFLOW_EXAMPLES: Record<keyof typeof WORKFLOW_SCHEMAS, Record<string, unknown>> = {
  ChoiceList: { stateKey: 'deliveryMethod', label: 'How should this be delivered?', options: [{ value: 'email', label: 'Email', description: 'Send to the selected address' }, { value: 'download', label: 'Download' }] },
  Steps: { stateKey: 'currentStep', steps: [{ key: 'details', label: 'Details' }, { key: 'confirm', label: 'Confirm' }], defaultStep: 'details' },
  Status: { dataBinding: 'operationStatus' },
};
