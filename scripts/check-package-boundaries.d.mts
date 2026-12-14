export interface BoundaryImportRecord {
  file: string;
  specifier: string;
  typeOnly: boolean;
}

export interface BoundaryEdge {
  from: string;
  to: string;
  imports: BoundaryImportRecord[];
}

export interface BoundaryGraph {
  nodes: string[];
  edges: BoundaryEdge[];
}

export interface BoundaryPolicy {
  version: number;
  description?: string;
  leafPackages?: string[];
  forbidPackagesImportingApps?: boolean;
  layers?: Record<string, string[]>;
}

export interface BoundaryExemption {
  from: string;
  to: string;
  reason: string;
  task: string;
}

export interface BoundaryViolation {
  kind:
    | 'malformed-exemption'
    | 'package-imports-app'
    | 'leaf-violation'
    | 'forbidden-upward-edge'
    | 'cycle';
  from?: string;
  to?: string;
  nodes?: string[];
  message: string;
}

export interface BoundaryReport {
  ok: boolean;
  summary: {
    nodeCount: number;
    edgeCount: number;
    rawCycleCount: number;
    cycleCount: number;
    violationCount: number;
    activeExemptionCount: number;
    staleExemptionCount: number;
  };
  nodes: string[];
  edges: Array<{ from: string; to: string; importCount: number }>;
  rawCycles: string[][];
  cycles: string[][];
  violations: BoundaryViolation[];
  activeExemptions: string[];
  staleExemptions: BoundaryExemption[];
}

export function scanWorkspaceBoundaries(repoRoot: string): BoundaryGraph;
export function findStronglyConnectedComponents(
  nodes: string[],
  edges: Array<{ from: string; to: string }>,
): string[][];
export function validateExemptions(exemptions: unknown): string[];
export function evaluateBoundaries(input: {
  graph: BoundaryGraph;
  policy: BoundaryPolicy;
  exemptions?: unknown;
}): BoundaryReport;
