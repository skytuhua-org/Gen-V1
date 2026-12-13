import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const SOURCE_FILE_RE = /\.(ts|tsx|mts|js|mjs)$/;
const STATIC_IMPORT_RE =
  /(?:^|[\n;])\s*(?:import|export)\s+(type\s+)?(?:[^'"\n;]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g;
const IGNORED_DIRS = new Set(['node_modules', 'dist', 'build', '.git', 'coverage']);

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
}

function toPosix(filePath) {
  return filePath.split(sep).join('/');
}

function resolveRelativeTarget(fromFile, specifier) {
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.js`,
    `${base}.mjs`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
    join(base, 'index.mts'),
    join(base, 'index.js'),
    join(base, 'index.mjs'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return base;
}

function nodeIdForFile(repoRoot, filePath) {
  const rel = toPosix(relative(repoRoot, filePath));
  const parts = rel.split('/');
  if ((parts[0] === 'packages' || parts[0] === 'apps') && parts.length >= 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  return null;
}

export function scanWorkspaceBoundaries(repoRoot) {
  const absRoot = resolve(repoRoot);
  const nodes = [];
  for (const rootDir of ['packages', 'apps']) {
    const dir = join(absRoot, rootDir);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && !IGNORED_DIRS.has(entry.name)) {
        nodes.push(`${rootDir}/${entry.name}`);
      }
    }
  }
  nodes.sort();
  const nodeSet = new Set(nodes);
  const edgeMap = new Map();

  const walk = (dir, ownerNode) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, ownerNode);
        continue;
      }
      if (!entry.isFile() || !SOURCE_FILE_RE.test(entry.name)) continue;

      const cleaned = stripComments(readFileSync(full, 'utf8'));
      const relFile = toPosix(relative(absRoot, full));
      const seen = new Set();

      const record = (specifier, typeOnly) => {
        const targetFile = resolveRelativeTarget(full, specifier);
        const targetNode = nodeIdForFile(absRoot, targetFile);
        if (!targetNode || targetNode === ownerNode || !nodeSet.has(targetNode)) return;
        const dedupeKey = `${targetNode}|${specifier}|${typeOnly ? 'type' : 'runtime'}`;
        if (seen.has(dedupeKey)) return;
        seen.add(dedupeKey);

        const edgeKey = `${ownerNode}->${targetNode}`;
        let edge = edgeMap.get(edgeKey);
        if (!edge) {
          edge = { from: ownerNode, to: targetNode, imports: [] };
          edgeMap.set(edgeKey, edge);
        }
        edge.imports.push({ file: relFile, specifier, typeOnly });
      };

      STATIC_IMPORT_RE.lastIndex = 0;
      let match;
      while ((match = STATIC_IMPORT_RE.exec(cleaned)) !== null) {
        record(match[2], Boolean(match[1]));
      }

      DYNAMIC_IMPORT_RE.lastIndex = 0;
      while ((match = DYNAMIC_IMPORT_RE.exec(cleaned)) !== null) {
        // `import('../foo').Bar` in TypeScript type annotations is still captured;
        // treating all relative dynamic imports conservatively prevents hiding edges.
        record(match[1], false);
      }
    }
  };

  for (const node of nodes) {
    walk(join(absRoot, node), node);
  }

  const edges = [...edgeMap.values()]
    .map((edge) => ({
      from: edge.from,
      to: edge.to,
      imports: [...edge.imports].sort((a, b) =>
        `${a.file}:${a.specifier}:${a.typeOnly}`.localeCompare(
          `${b.file}:${b.specifier}:${b.typeOnly}`,
        ),
      ),
    }))
    .sort((a, b) => `${a.from}->${a.to}`.localeCompare(`${b.from}->${b.to}`));

  return { nodes, edges };
}

export function findStronglyConnectedComponents(nodes, edges) {
  const adj = new Map(nodes.map((n) => [n, []]));
  for (const edge of edges) {
    if (adj.has(edge.from) && adj.has(edge.to)) {
      adj.get(edge.from).push(edge.to);
    }
  }
  for (const list of adj.values()) list.sort();

  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const stack = [];
  const onStack = new Set();
  const sccs = [];

  const strongConnect = (v) => {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp = [];
      while (true) {
        const w = stack.pop();
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length > 1) {
        sccs.push(comp.sort());
      }
    }
  };

  for (const node of [...nodes].sort()) {
    if (!indices.has(node)) strongConnect(node);
  }

  return sccs.sort((a, b) => a.join(',').localeCompare(b.join(',')));
}

export function validateExemptions(exemptions) {
  const errors = [];
  if (!Array.isArray(exemptions)) {
    return ['Exemptions file must contain a JSON array'];
  }
  const seen = new Set();
  let prevKey = '';
  for (let i = 0; i < exemptions.length; i += 1) {
    const entry = exemptions[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`Exemption[${i}] must be an object`);
      continue;
    }
    const { from, to, reason, task } = entry;
    if (typeof from !== 'string' || !/^(packages|apps)\/[a-z0-9-]+$/.test(from)) {
      errors.push(`Exemption[${i}] has invalid "from": ${String(from)}`);
    }
    if (typeof to !== 'string' || !/^(packages|apps)\/[a-z0-9-]+$/.test(to)) {
      errors.push(`Exemption[${i}] has invalid "to": ${String(to)}`);
    }
    if (from === to) {
      errors.push(`Exemption[${i}] cannot exempt self-edge ${String(from)}`);
    }
    if (typeof reason !== 'string' || reason.trim().length < 10) {
      errors.push(`Exemption[${i}] must provide an actionable reason (>=10 chars)`);
    }
    if (typeof task !== 'string' || !/^(?:#\d+\s+)?T\d+$/.test(task.trim())) {
      errors.push(`Exemption[${i}] must reference a task ID (e.g. "#3784 T05"), got ${String(task)}`);
    }
    const key = `${from}->${to}`;
    if (seen.has(key)) {
      errors.push(`Duplicate exemption for edge ${key}`);
    }
    seen.add(key);
    if (prevKey && key.localeCompare(prevKey) < 0) {
      errors.push(`Exemptions must be sorted by "from->to" (${key} appeared after ${prevKey})`);
    }
    prevKey = key;
  }
  return errors;
}

export function evaluateBoundaries({ graph, policy, exemptions = [] }) {
  const violations = [];
  const exemptionErrors = validateExemptions(exemptions);
  for (const err of exemptionErrors) {
    violations.push({ kind: 'malformed-exemption', message: err });
  }

  const exemptionMap = new Map();
  if (exemptionErrors.length === 0) {
    for (const ex of exemptions) {
      exemptionMap.set(`${ex.from}->${ex.to}`, ex);
    }
  }

  const leafSet = new Set(policy.leafPackages ?? []);
  const layerRank = new Map();
  for (const [rankStr, members] of Object.entries(policy.layers ?? {})) {
    const rank = Number(rankStr);
    for (const member of members) {
      layerRank.set(member, rank);
    }
  }

  const usedExemptions = new Set();
  const nonExemptEdges = [];

  for (const edge of graph.edges) {
    const key = `${edge.from}->${edge.to}`;
    const isExempt = exemptionMap.has(key);
    let edgeViolation = null;

    if (policy.forbidPackagesImportingApps && edge.from.startsWith('packages/') && edge.to.startsWith('apps/')) {
      edgeViolation = {
        kind: 'package-imports-app',
        from: edge.from,
        to: edge.to,
        message: `Forbidden package-to-app import: ${key}`,
      };
    } else if (leafSet.has(edge.from)) {
      edgeViolation = {
        kind: 'leaf-violation',
        from: edge.from,
        to: edge.to,
        message: `Leaf package violation: ${edge.from} must not import ${edge.to}`,
      };
    } else if (layerRank.has(edge.from) && layerRank.has(edge.to)) {
      const fromRank = layerRank.get(edge.from);
      const toRank = layerRank.get(edge.to);
      if (fromRank < toRank) {
        edgeViolation = {
          kind: 'forbidden-upward-edge',
          from: edge.from,
          to: edge.to,
          message: `Forbidden upward layer edge: ${edge.from} (layer ${fromRank}) -> ${edge.to} (layer ${toRank})`,
        };
      }
    }

    if (isExempt) {
      usedExemptions.add(key);
    } else {
      nonExemptEdges.push(edge);
      if (edgeViolation) {
        violations.push(edgeViolation);
      }
    }
  }

  const rawCycles = findStronglyConnectedComponents(graph.nodes, graph.edges);
  const cycles = findStronglyConnectedComponents(graph.nodes, nonExemptEdges);
  for (const scc of cycles) {
    violations.push({
      kind: 'cycle',
      nodes: scc,
      message: `Package import cycle detected: ${scc.join(' <-> ')}`,
    });
  }

  const staleExemptions = [];
  const presentKeys = new Set(graph.edges.map((e) => `${e.from}->${e.to}`));
  for (const [key, ex] of exemptionMap.entries()) {
    if (!presentKeys.has(key)) {
      staleExemptions.push(ex);
    }
  }

  return {
    ok: violations.length === 0,
    summary: {
      nodeCount: graph.nodes.length,
      edgeCount: graph.edges.length,
      rawCycleCount: rawCycles.length,
      cycleCount: cycles.length,
      violationCount: violations.length,
      activeExemptionCount: usedExemptions.size,
      staleExemptionCount: staleExemptions.length,
    },
    nodes: graph.nodes,
    edges: graph.edges.map((e) => ({
      from: e.from,
      to: e.to,
      importCount: e.imports.length,
    })),
    rawCycles,
    cycles,
    violations,
    activeExemptions: [...usedExemptions].sort(),
    staleExemptions,
  };
}

function parseArgs(argv) {
  const opts = {
    json: false,
    repo: process.cwd(),
    policy: null,
    exemptions: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--repo' && argv[i + 1]) opts.repo = argv[++i];
    else if (arg === '--policy' && argv[i + 1]) opts.policy = argv[++i];
    else if (arg === '--exemptions' && argv[i + 1]) opts.exemptions = argv[++i];
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const repoRoot = resolve(opts.repo);
  const policyPath = opts.policy
    ? resolve(opts.policy)
    : resolve(repoRoot, 'scripts/package-boundary-policy.json');
  const exemptionsPath = opts.exemptions
    ? resolve(opts.exemptions)
    : resolve(repoRoot, 'scripts/package-boundary-exemptions.json');

  const policy = JSON.parse(readFileSync(policyPath, 'utf8'));
  const exemptions = existsSync(exemptionsPath)
    ? JSON.parse(readFileSync(exemptionsPath, 'utf8'))
    : [];

  const graph = scanWorkspaceBoundaries(repoRoot);
  const report = evaluateBoundaries({ graph, policy, exemptions });

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.ok) {
    console.log(
      `Package boundary check passed: ${report.summary.nodeCount} nodes, ${report.summary.edgeCount} edges, ${report.summary.activeExemptionCount} active exemption(s), ${report.summary.rawCycleCount} raw cycle SCC(s).`,
    );
  } else {
    console.error('Package boundary check failed:');
    for (const v of report.violations) {
      console.error(`  - [${v.kind}] ${v.message}`);
    }
  }
  process.exit(report.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
