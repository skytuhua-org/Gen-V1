import { DOCUMENT_SCHEMAS } from '../../../packages/ui-catalog/documents';

export function resourceContentUrl(resourceId: string, resourcePath?: string) {
  const parsed = DOCUMENT_SCHEMAS.DocumentPreview.parse({ resourceId, ...(resourcePath === undefined ? {} : { resourcePath }) });
  const query = parsed.resourcePath === undefined ? '' : `?${new URLSearchParams({ path: parsed.resourcePath })}`;
  return `/api/resources/${encodeURIComponent(parsed.resourceId)}/content${query}`;
}
