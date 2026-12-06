import {draftTransferReferencesSchema, shellNavigationPageSchema, shellResourcePageSchema, shellSettingsReadModelSchema, shellThreadPageSchema, threadNavigationRowSchema} from '../../../packages/contracts/shell-read-models.ts';
import {checkedResponse} from './response-validation.ts';
import {authenticated, csrfToken, read} from './api.ts';

export interface ShellNavigationQuery {limit?: number; cursor?: string; archived?: boolean; text?: string}
const query = (input: Record<string, string | number | boolean | undefined>) => new URLSearchParams(Object.entries(input).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])).toString();
const get = (path: string, signal?: AbortSignal) => authenticated(() => fetch(path, {credentials: 'same-origin', cache: 'no-store', signal})).then(read<unknown>);
const invalid = 'The shell metadata response is invalid.';
export const getShellNavigation = (input: ShellNavigationQuery = {}, signal?: AbortSignal) => get('/api/shell/navigation?' + query({...input}), signal).then(value=>checkedResponse(shellNavigationPageSchema,value,invalid));
export const getShellNavigationItem = (id: string, signal?: AbortSignal) => get('/api/shell/navigation/' + encodeURIComponent(id), signal).then(value=>checkedResponse(threadNavigationRowSchema,value,invalid));
export const getShellSettingsReadModel = (signal?: AbortSignal) => get('/api/shell/settings', signal).then(value=>checkedResponse(shellSettingsReadModelSchema,value,invalid));
export const getShellArchive = (input: {limit?: number; cursor?: string} = {}, signal?: AbortSignal) => get('/api/shell/archive?' + query({...input}), signal).then(value=>checkedResponse(shellThreadPageSchema,value,invalid));
export const getShellResources = (input: {limit?: number; cursor?: string; threadId?: string} = {}, signal?: AbortSignal) => get('/api/shell/resources?' + query({...input}), signal).then(value=>checkedResponse(shellResourcePageSchema,value,invalid));
export const getDraftTransferReferences = (keys: string[], signal?: AbortSignal) => authenticated(() => fetch('/api/shell/draft-references', {method: 'POST', credentials: 'same-origin', cache: 'no-store', signal, headers: {'Content-Type': 'application/json', 'x-harness-csrf': csrfToken}, body: JSON.stringify({keys})})).then(read<unknown>).then(value=>checkedResponse(draftTransferReferencesSchema,value,invalid));
