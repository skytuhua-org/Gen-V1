import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface PackageEdge {
  from: string;
  to: string;
  runtime: string[];
  typeOnly: string[];
}

export interface PackageImportGraph {
  packages: string[];
  edges: Map<string, PackageEdge>;
}

export interface CycleBaselineEntry {
  pair: readonly [string, string];
  maxRuntimeAtoB: number;
  maxTypeAtoB: number;
  maxRuntimeBtoA: number;
  maxTypeBtoA: number;
  owner: string;
  plannedCut: string;
}

/**
 * Reviewed historical mutual package cycles on main@dcbb0c67b773 (#3737).
 * The contracts <-> storage cycle was broken in PR #4435 and is permanently forbidden.
 * New cycles or edge-count increases fail closed; eliminated cycles must be removed here.
 */
export const HISTORICAL_CYCLE_BASELINE: readonly CycleBaselineEntry[] = [
  {
    pair: ['capabilities', 'core'],
    // 2026-12-15: 11 -> 13 for the #1311 image.save capability extraction — the
    // image_save_prepare/image.save domain path (capabilities) shares validateImageBytes
    // (core/generated-images) and validateImageSavePath/writeImageFile (core/image-save)
    // with the core command path by design; both modules are leaf logic consumed by
    // both layers, and the planned-cut extraction to contracts remains the long-term fix.
    maxRuntimeAtoB: 13,
    maxTypeAtoB: 1,
    maxRuntimeBtoA: 9,
    maxTypeBtoA: 3,
    owner: 'area:runtime',
    plannedCut: 'Extract shared capability error/audit interfaces into packages/contracts',
  },
  {
    pair: ['capabilities', 'workspace'],
    maxRuntimeAtoB: 1,
    maxTypeAtoB: 0,
    maxRuntimeBtoA: 6,
    maxTypeBtoA: 2,
    owner: 'area:runtime',
    plannedCut: 'Move shared workspace path helper imported by capabilities into leaf contract/util',
  },
  {
    pair: ['core', 'integrations'],
    maxRuntimeAtoB: 1,
    maxTypeAtoB: 0,
    maxRuntimeBtoA: 7,
    maxTypeBtoA: 0,
    owner: 'area:runtime',
    plannedCut: 'Inject integration adapter seam into core instead of importing packages/integrations',
  },
  {
    pair: ['core', 'research'],
    maxRuntimeAtoB: 1,
    maxTypeAtoB: 0,
    maxRuntimeBtoA: 2,
    maxTypeBtoA: 0,
    owner: 'area:runtime',
    plannedCut: 'Invert core -> research dependency behind a contracts interface',
  },
  {
    pair: ['core', 'runtime'],
    maxRuntimeAtoB: 10,
    maxTypeAtoB: 2,
    maxRuntimeBtoA: 9,
    maxTypeBtoA: 1,
    owner: 'area:runtime',
    plannedCut: 'Route runtime callbacks and session contracts through packages/contracts',
  },
  {
    pair: ['core', 'runtime-hermes'],
    maxRuntimeAtoB: 0,
    maxTypeAtoB: 4,
    maxRuntimeBtoA: 25,
    maxTypeBtoA: 0,
    owner: 'area:runtime',
    plannedCut: 'Move Hermes type-only shapes imported by core into packages/contracts',
  },
  {
    pair: ['core', 'runtime-official'],
    maxRuntimeAtoB: 1,
    maxTypeAtoB: 0,
    maxRuntimeBtoA: 12,
    maxTypeBtoA: 0,
    owner: 'area:runtime',
    plannedCut: 'Pass official runtime factory via server composition instead of core direct import',
  },
  {
    pair: ['core', 'runtime-pi'],
    maxRuntimeAtoB: 1,
    maxTypeAtoB: 2,
    maxRuntimeBtoA: 19,
    maxTypeBtoA: 0,
    owner: 'area:runtime',
    plannedCut: 'Move Pi runtime contract types to packages/contracts and inject adapter',
  },
  {
    pair: ['core', 'workspace'],
    maxRuntimeAtoB: 10,
    maxTypeAtoB: 3,
    // 51 -> 52 under #3786 T06: the spec-mandated move of the managed-child
    // allocation commitment construction out of contracts into
    // core/managed-child-workspace-operations.ts costs exactly one
    // workspace -> core edge (the allocation verifier re-computing expected
    // args). Contracts must stay a pure schema leaf, so the edge is inherent
    // to decoupling the vocabulary from the computation.
    maxRuntimeBtoA: 52,
    maxTypeBtoA: 2,
    owner: 'area:runtime',
    plannedCut: 'Split workspace domain helpers consumed by core into contracts or narrow seam',
  },
  {
    pair: ['runtime', 'runtime-official'],
    maxRuntimeAtoB: 3,
    maxTypeAtoB: 0,
    maxRuntimeBtoA: 8,
    maxTypeBtoA: 1,
    owner: 'area:runtime',
    plannedCut: 'Move shared runtime provider helpers out of runtime-official into packages/runtime',
  },
  {
    pair: ['runtime', 'runtime-pi'],
    maxRuntimeAtoB: 8,
    maxTypeAtoB: 0,
    maxRuntimeBtoA: 7,
    maxTypeBtoA: 2,
    owner: 'area:runtime',
    plannedCut: 'Register Pi runtime provider from composition root instead of packages/runtime importing runtime-pi',
  },
];

export interface TransitiveSccBaselineEntry {
  pkg: string;
  cyclePath: string;
  owner: string;
  plannedCut: string;
}

/**
 * Packages that participate in a 3+-node transitive cycle without a direct mutual 2-cycle.
 * Breaking contracts -> plugins / contracts -> desktop-contract (#3784 T01) removed desktop-contract and ui-catalog.
 * Breaking storage -> capabilities removes the remaining entry.
 */
export const HISTORICAL_TRANSITIVE_SCC_MEMBERS: readonly TransitiveSccBaselineEntry[] = [
  {
    pkg: 'storage',
    cyclePath: 'storage -> capabilities -> core -> storage',
    owner: 'area:runtime',
    plannedCut: 'Replace storage -> capabilities runtime helper import with a narrow injected seam or contracts helper',
  },
];

export const FORBIDDEN_EDGES: readonly (readonly [string, string, string])[] = [
  ['contracts', 'storage', 'PR #4435 broke the contracts -> storage cycle (#3737); contracts must stay below storage'],
  ['contracts', 'plugins', '#3784 T01 moved plugin identity/surface schemas into packages/contracts; contracts is a leaf'],
  ['contracts', 'desktop-contract', '#3784 T01 moved desktop layout parsers/types into packages/contracts; contracts is a leaf'],
];

const SOURCE_FILE_RE = /\.(ts|tsx|mts|js|mjs)$/;
const IMPORT_EXPORT_RE = /(?:^|[\n;])\s*(?:import|export)\s+(type\s+)?(?:[^'"\n;]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
}

export function scanPackageImportGraph(repoRoot: string): PackageImportGraph {
  const packagesRoot = resolve(repoRoot, 'packages');
  const packages = readdirSync(packagesRoot)
    .filter(entry => statSync(join(packagesRoot, entry)).isDirectory())
    .sort();
  const packageSet = new Set(packages);
  const edges = new Map<string, PackageEdge>();

  const walk = (dir: string, pkg: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue;
        walk(full, pkg);
      } else if (SOURCE_FILE_RE.test(entry.name)) {
        const cleaned = stripComments(readFileSync(full, 'utf8'));
        IMPORT_EXPORT_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = IMPORT_EXPORT_RE.exec(cleaned))) {
          const isType = Boolean(match[1]);
          const specifier = match[2]!;
          const targetAbs = resolve(dirname(full), specifier);
          const relToPackages = relative(packagesRoot, targetAbs);
          if (relToPackages.startsWith('..')) continue;
          const targetPkg = relToPackages.split(sep)[0];
          if (!targetPkg || targetPkg === pkg || !packageSet.has(targetPkg)) continue;
          const key = `${pkg}->${targetPkg}`;
          let edge = edges.get(key);
          if (!edge) {
            edge = { from: pkg, to: targetPkg, runtime: [], typeOnly: [] };
            edges.set(key, edge);
          }
          const relFile = relative(repoRoot, full).split(sep).join('/');
          const ref = `${relFile} -> ${specifier}`;
          if (isType) edge.typeOnly.push(ref);
          else edge.runtime.push(ref);
        }
      }
    }
  };

  for (const pkg of packages) {
    walk(join(packagesRoot, pkg), pkg);
  }
  return { packages, edges };
}

export function findStronglyConnectedComponents(
  nodes: readonly string[],
  edges: ReadonlyMap<string, PackageEdge>,
  runtimeOnly = false,
): string[][] {
  const adj = new Map<string, string[]>();
  for (const node of nodes) adj.set(node, []);
  for (const edge of edges.values()) {
    if (runtimeOnly && edge.runtime.length === 0) continue;
    adj.get(edge.from)?.push(edge.to);
  }

  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const sccs: string[][] = [];

  const strongConnect = (v: string) => {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      if (comp.length > 1) sccs.push(comp.sort());
    }
  };

  for (const node of nodes) {
    if (!indices.has(node)) strongConnect(node);
  }
  return sccs.sort((a, b) => a.join(',').localeCompare(b.join(',')));
}

export interface CycleCheckResult {
  ok: boolean;
  errors: string[];
  mutualCycles: string[];
  sccs: string[][];
  runtimeSccs: string[][];
}

export function checkPackageCycles(
  graph: PackageImportGraph,
  baseline: readonly CycleBaselineEntry[] = HISTORICAL_CYCLE_BASELINE,
): CycleCheckResult {
  const errors: string[] = [];

  for (const [from, to, reason] of FORBIDDEN_EDGES) {
    const edge = graph.edges.get(`${from}->${to}`);
    if (edge && (edge.runtime.length > 0 || edge.typeOnly.length > 0)) {
      errors.push(
        `Forbidden edge ${from}->${to} reintroduced (runtime=${edge.runtime.length}, typeOnly=${edge.typeOnly.length}): ${reason}`,
      );
    }
  }

  const baselineMap = new Map<string, CycleBaselineEntry>();
  for (const entry of baseline) {
    const [a, b] = entry.pair[0] < entry.pair[1] ? entry.pair : [entry.pair[1], entry.pair[0]];
    baselineMap.set(`${a}<->${b}`, entry);
  }

  const mutualCycles: string[] = [];
  for (const edge of graph.edges.values()) {
    if (edge.from >= edge.to) continue;
    const rev = graph.edges.get(`${edge.to}->${edge.from}`);
    if (!rev) continue;
    const pairKey = `${edge.from}<->${edge.to}`;
    mutualCycles.push(pairKey);
    const allowed = baselineMap.get(pairKey);
    if (!allowed) {
      errors.push(
        `New mutual package cycle detected: ${pairKey} (${edge.from}->${edge.to} rt=${edge.runtime.length} ty=${edge.typeOnly.length}; ${edge.to}->${edge.from} rt=${rev.runtime.length} ty=${rev.typeOnly.length})`,
      );
      continue;
    }
    if (edge.runtime.length > allowed.maxRuntimeAtoB) {
      errors.push(`Cycle edge ${edge.from}->${edge.to} runtime imports grew (${edge.runtime.length} > baseline ${allowed.maxRuntimeAtoB})`);
    }
    if (edge.typeOnly.length > allowed.maxTypeAtoB) {
      errors.push(`Cycle edge ${edge.from}->${edge.to} type-only imports grew (${edge.typeOnly.length} > baseline ${allowed.maxTypeAtoB})`);
    }
    if (rev.runtime.length > allowed.maxRuntimeBtoA) {
      errors.push(`Cycle edge ${edge.to}->${edge.from} runtime imports grew (${rev.runtime.length} > baseline ${allowed.maxRuntimeBtoA})`);
    }
    if (rev.typeOnly.length > allowed.maxTypeBtoA) {
      errors.push(`Cycle edge ${edge.to}->${edge.from} type-only imports grew (${rev.typeOnly.length} > baseline ${allowed.maxTypeBtoA})`);
    }
  }

  // Detect any multi-node SCCs containing a package not already in a baselined mutual cycle or transitive SCC entry.
  const baselinedPackages = new Set<string>();
  for (const entry of baseline) {
    baselinedPackages.add(entry.pair[0]);
    baselinedPackages.add(entry.pair[1]);
  }
  for (const entry of HISTORICAL_TRANSITIVE_SCC_MEMBERS) {
    baselinedPackages.add(entry.pkg);
  }
  const sccs = findStronglyConnectedComponents(graph.packages, graph.edges, false);
  const runtimeSccs = findStronglyConnectedComponents(graph.packages, graph.edges, true);
  const allSccPackages = new Set(sccs.flat());
  for (const scc of sccs) {
    const unbaselined = scc.filter(pkg => !baselinedPackages.has(pkg));
    if (unbaselined.length > 0) {
      errors.push(`New package cycle SCC includes unbaselined package(s) [${unbaselined.join(', ')}] in SCC [${scc.join(', ')}]`);
    }
  }
  for (const entry of HISTORICAL_TRANSITIVE_SCC_MEMBERS) {
    if (!allSccPackages.has(entry.pkg)) {
      errors.push(`Stale transitive SCC baseline entry ${entry.pkg}: no longer in any SCC; remove it from HISTORICAL_TRANSITIVE_SCC_MEMBERS`);
    }
  }

  for (const [pairKey] of baselineMap) {
    if (!mutualCycles.includes(pairKey)) {
      errors.push(`Stale cycle baseline entry ${pairKey}: cycle no longer exists; remove it from HISTORICAL_CYCLE_BASELINE`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    mutualCycles: mutualCycles.sort(),
    sccs,
    runtimeSccs,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const graph = scanPackageImportGraph(process.cwd());
  const result = checkPackageCycles(graph);
  console.log(
    `Package cycle ratchet: ${graph.packages.length} packages, ${graph.edges.size} cross-package edges, ${result.mutualCycles.length} baselined mutual cycles, ${result.sccs.length} SCC(s) (${result.runtimeSccs.length} runtime-only).`,
  );
  if (!result.ok) {
    for (const error of result.errors) console.error(`ERROR: ${error}`);
    process.exit(1);
  }
}
