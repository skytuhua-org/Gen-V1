import {normalizeThreadTitle,type Thread} from '../../../packages/contracts';

export function displayThreadTitle(thread?:Pick<Thread,'title'>|null,fallback='New conversation'):string {
  return thread && thread.title != null ? normalizeThreadTitle(thread.title)||fallback : fallback;
}
