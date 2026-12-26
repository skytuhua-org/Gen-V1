import {shellResourcePageSchema, shellSettingsReadModelSchema, shellThreadPageSchema} from '../../../packages/contracts/shell-read-models.ts';
import {checkedResponse} from './response-validation.ts';
import {getJson} from './api.ts';

const query = (input: Record<string, string | number | boolean | undefined>) => new URLSearchParams(Object.entries(input).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])).toString();
const invalid = 'The shell metadata response is invalid.';
export const getShellSettingsReadModel = (signal?: AbortSignal) => getJson<unknown>('/api/shell/settings', signal).then(value=>checkedResponse(shellSettingsReadModelSchema,value,invalid));
export const getShellArchive = (input: {limit?: number; cursor?: string} = {}, signal?: AbortSignal) => getJson<unknown>('/api/shell/archive?' + query({...input}), signal).then(value=>checkedResponse(shellThreadPageSchema,value,invalid));
export const getShellResources = (input: {limit?: number; cursor?: string; threadId?: string} = {}, signal?: AbortSignal) => getJson<unknown>('/api/shell/resources?' + query({...input}), signal).then(value=>checkedResponse(shellResourcePageSchema,value,invalid));
