import { everyday, multiTurn, repository, coding, ui, longRunning, repoScaleHoldout, memoryPristine, memoryStress } from './fixtures/workloads.ts';

export const categories = ['everyday', 'multi-turn', 'repository', 'coding', 'ui', 'long-running'] as const;
export type Category = typeof categories[number];
export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
export type Channel = 'artifact' | 'filesystem' | 'host' | 'test' | 'browser' | 'review';
export type Check = { channel: Channel; key: string; expected: Json; critical: boolean };
export interface TaskCase {
  id: string;
  category: Category;
  split: 'development' | 'screening';
  turns: readonly string[];
  fixtures: Readonly<Record<string, string>>;
  setup: Json;
  checks: readonly Check[];
}

type Workload = Omit<TaskCase, 'category' | 'split'>;

const workloads: Record<Category, readonly Workload[]> = {
  everyday, 'multi-turn': [...multiTurn, ...memoryPristine, ...memoryStress], repository, coding: [...coding, ...repoScaleHoldout], ui, 'long-running': longRunning,
};

export const cases: readonly TaskCase[] = categories.flatMap(category =>
  workloads[category].map((row, index) => ({
    ...row, category, split: index < 5 ? 'development' : 'screening',
  })),
);

export const suiteVersion = 'gen-v1-token-efficiency-screening-v1';
export const verifierVersion = 'gen-v1-token-efficiency-evidence-v1';
