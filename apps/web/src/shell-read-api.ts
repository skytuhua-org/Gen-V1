import {draftTransferReferencesSchema, shellNavigationPageSchema, shellResourcePageSchema, shellSettingsReadModelSchema, shellThreadPageSchema, threadNavigationRowSchema} from '../../../packages/contracts/shell-read-models.ts';
import {checkedResponse} from './response-validation.ts';
import {getJson, postJson} from './api.ts';

export interface ShellNavigationQuery {limit?: number; cursor?: string; archived?: boolean; text?: string}
const query = (input: Record<string, string | number | boolean | undefined>) => new URLSearchParams(Object.entries(input).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])).toString();
const invalid = 'The shell metadata response is invalid.';
export const getShellNavigation = (input: ShellNavigationQuery = {}, signal?: AbortSignal) => getJson<unknown>('/api/shell/navigation?' + query({...input}), signal).then(value=>checkedResponse(shellNavigationPageSchema,value,invalid));
export const getShellNavigationItem = (id: string, signal?: AbortSignal) => getJson<unknown>('/api/shell/navigation/' + encodeURIComponent(id), signal).then(value=>checkedResponse(threadNavigationRowSchema,value,invalid));
export const getShellSettingsReadModel = (signal?: AbortSignal) => getJson<unknown>('/api/shell/settings', signal).then(value=>checkedResponse(shellSettingsReadModelSchema,value,invalid));
export const getShellArchive = (input: {limit?: number; cursor?: string} = {}, signal?: AbortSignal) => getJson<unknown>('/api/shell/archive?' + query({...input}), signal).then(value=>checkedResponse(shellThreadPageSchema,value,invalid));
export const getShellResources = (input: {limit?: number; cursor?: string; threadId?: string} = {}, signal?: AbortSignal) => getJson<unknown>('/api/shell/resources?' + query({...input}), signal).then(value=>checkedResponse(shellResourcePageSchema,value,invalid));
export const getDraftTransferReferences = (keys: string[], signal?: AbortSignal) => postJson<unknown>('/api/shell/draft-references', {keys}, signal).then(value=>checkedResponse(draftTransferReferencesSchema,value,invalid));
