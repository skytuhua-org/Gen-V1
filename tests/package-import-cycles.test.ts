import { describe, expect, it } from 'vitest';
import {
  checkPackageCycles,
  HISTORICAL_CYCLE_BASELINE,
  scanPackageImportGraph,
  type PackageEdge,
  type PackageImportGraph,
} from '../scripts/check-package-cycles.ts';

function cloneGraph(graph: PackageImportGraph): PackageImportGraph {
  const edges = new Map<string, PackageEdge>();
  for (const [k, v] of graph.edges) {
    edges.set(k, { from: v.from, to: v.to, runtime: [...v.runtime], typeOnly: [...v.typeOnly] });
  }
  return { packages: [...graph.packages], edges };
}

describe('package import cycle guard (#3737)', () => {
  const liveGraph = scanPackageImportGraph(process.cwd());

  it('confirms contracts -> storage remains zero after PR #4435 while storage -> contracts is intact', () => {
    expect(liveGraph.edges.get('contracts->storage')).toBeUndefined();
    const downward = liveGraph.edges.get('storage->contracts');
    expect(downward).toBeDefined();
    expect((downward?.runtime.length ?? 0) + (downward?.typeOnly.length ?? 0)).toBeGreaterThan(0);
  });

  it('passes the cycle ratchet on the current workspace with explicit owners on every baselined cycle', () => {
    const result = checkPackageCycles(liveGraph);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    for (const entry of HISTORICAL_CYCLE_BASELINE) {
      expect(entry.owner.trim().length).toBeGreaterThan(0);
      expect(entry.plannedCut.trim().length).toBeGreaterThan(0);
    }
  });

  it('fails closed if a contracts -> storage import is reintroduced (runtime or type-only)', () => {
    for (const kind of ['runtime', 'typeOnly'] as const) {
      const mutated = cloneGraph(liveGraph);
      mutated.edges.set('contracts->storage', {
        from: 'contracts',
        to: 'storage',
        runtime: kind === 'runtime' ? ['packages/contracts/bad.ts -> ../storage/store.ts'] : [],
        typeOnly: kind === 'typeOnly' ? ['packages/contracts/bad.ts -> ../storage/store.ts'] : [],
      });
      const result = checkPackageCycles(mutated);
      expect(result.ok).toBe(false);
      expect(result.errors.join('\n')).toMatch(/Forbidden edge contracts->storage/);
    }
  });

  it('fails closed when a new mutual or 3-package cycle is introduced', () => {
    const mutual = cloneGraph(liveGraph);
    mutual.edges.set('ui-catalog->storage', { from: 'ui-catalog', to: 'storage', runtime: ['a'], typeOnly: [] });
    mutual.edges.set('storage->ui-catalog', { from: 'storage', to: 'ui-catalog', runtime: ['b'], typeOnly: [] });
    const mutualResult = checkPackageCycles(mutual);
    expect(mutualResult.ok).toBe(false);
    expect(mutualResult.errors.join('\n')).toMatch(/New mutual package cycle detected: storage<->ui-catalog/);

    const tri = cloneGraph(liveGraph);
    tri.edges.set('ui-shell->host-environment', { from: 'ui-shell', to: 'host-environment', runtime: ['a'], typeOnly: [] });
    tri.edges.set('host-environment->widgets', { from: 'host-environment', to: 'widgets', runtime: ['b'], typeOnly: [] });
    tri.edges.set('widgets->ui-shell', { from: 'widgets', to: 'ui-shell', runtime: ['c'], typeOnly: [] });
    const triResult = checkPackageCycles(tri);
    expect(triResult.ok).toBe(false);
    expect(triResult.errors.join('\n')).toMatch(/New package cycle SCC/);
  });

  it('fails closed when a baselined cycle grows or becomes stale after elimination', () => {
    const grown = cloneGraph(liveGraph);
    grown.edges.get('contracts->plugins')!.runtime.push('packages/contracts/extra.ts -> ../plugins/index.ts');
    const grownResult = checkPackageCycles(grown);
    expect(grownResult.ok).toBe(false);
    expect(grownResult.errors.join('\n')).toMatch(/contracts->plugins runtime imports grew/);

    const tightened = cloneGraph(liveGraph);
    tightened.edges.delete('contracts->plugins');
    const staleResult = checkPackageCycles(tightened);
    expect(staleResult.ok).toBe(false);
    expect(staleResult.errors.join('\n')).toMatch(/Stale cycle baseline entry contracts<->plugins/);
  });
});
