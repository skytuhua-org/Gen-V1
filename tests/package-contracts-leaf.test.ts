import { describe, expect, it } from 'vitest';
import {
  checkPackageCycles,
  scanPackageImportGraph,
  type PackageEdge,
  type PackageImportGraph,
} from '../scripts/check-package-cycles.ts';
import { pluginIdSchema, pluginSurfaceSchema } from '../packages/contracts/plugin-identity.ts';
import {
  desktopId,
  desktopSurfaceKey,
  parseDesktopLayout,
  parseDesktopSurface,
} from '../packages/contracts/desktop-layout.ts';
import * as pluginsContracts from '../packages/plugins/contracts.ts';
import * as desktopContract from '../packages/desktop-contract/index.ts';

function cloneGraph(graph: PackageImportGraph): PackageImportGraph {
  const edges = new Map<string, PackageEdge>();
  for (const [k, v] of graph.edges) {
    edges.set(k, { from: v.from, to: v.to, runtime: [...v.runtime], typeOnly: [...v.typeOnly] });
  }
  return { packages: [...graph.packages], edges };
}

describe('packages/contracts leaf boundary (#3784 T01)', () => {
  const liveGraph = scanPackageImportGraph(process.cwd());

  it('has zero outgoing cross-package imports from packages/contracts', () => {
    const outgoing = [...liveGraph.edges.values()].filter((edge) => edge.from === 'contracts');
    expect(outgoing).toEqual([]);
  });

  it('preserves compatibility re-exports in packages/plugins and packages/desktop-contract while narrowing live desktop surfaces', () => {
    expect(pluginsContracts.pluginIdSchema).toBe(pluginIdSchema);
    expect(pluginsContracts.pluginSurfaceSchema).toBe(pluginSurfaceSchema);
    expect(desktopContract.desktopId).toBe(desktopId);
    expect(desktopContract.desktopSurfaceKey).toBe(desktopSurfaceKey);
    expect(desktopContract.parseDesktopLayout).toBe(parseDesktopLayout);
    expect(desktopContract.parseDesktopSurface({ kind: 'main' })).toEqual({ kind: 'main' });
    expect(() => desktopContract.parseDesktopSurface({ kind: 'plugin', pluginId: 'acme-tools', scopeId: 'scope-1', surfaceId: 'view-1' })).toThrow(/Unsupported desktop surface/);
  });

  it('rejects invalid plugin surface extra fields and invalid desktop surfaces', () => {
    expect(
      pluginSurfaceSchema.safeParse({
        kind: 'plugin',
        pluginId: 'acme-tools',
        scopeId: 'scope-1',
        surfaceId: 'view-1',
        extraField: 'forbidden',
      }).success,
    ).toBe(false);

    expect(pluginIdSchema.safeParse('host').success).toBe(false);
    expect(() =>
      parseDesktopSurface({
        kind: 'plugin',
        pluginId: 'acme-tools',
        scopeId: 'scope-1',
        surfaceId: 'view-1',
        unexpected: true,
      }),
    ).toThrow(/Unknown desktop surface property/);

    const validLayout = parseDesktopLayout({
      version: 1,
      windows: [
        {
          surface: { kind: 'main' },
          bounds: { x: 0, y: 0, width: 1200, height: 800 },
          visible: true,
          alwaysOnTop: false,
        },
        {
          surface: {
            kind: 'plugin',
            pluginId: 'acme-tools',
            scopeId: 'scope-1',
            surfaceId: 'view-1',
          },
          bounds: { x: 100, y: 100, width: 640, height: 480 },
          visible: true,
          alwaysOnTop: false,
        },
      ],
    });
    expect(validLayout.windows).toHaveLength(2);
    expect(desktopSurfaceKey(validLayout.windows[1]!.surface)).toBe('plugin|acme-tools|scope-1|view-1|');
  });

  it('fails closed when synthetic contracts -> storage, plugins, or desktop-contract edges are introduced', () => {
    for (const target of ['storage', 'plugins', 'desktop-contract'] as const) {
      const mutated = cloneGraph(liveGraph);
      mutated.edges.set(`contracts->${target}`, {
        from: 'contracts',
        to: target,
        runtime: [`packages/contracts/bad.ts -> ../${target}/index.ts`],
        typeOnly: [],
      });
      const result = checkPackageCycles(mutated);
      expect(result.ok).toBe(false);
      expect(result.errors.join('\n')).toMatch(new RegExp(`Forbidden edge contracts->${target}`));
    }
  });
});
