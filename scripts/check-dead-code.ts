import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// Dead-code ratchet: knip findings must never grow beyond the reviewed baseline in
// scripts/dead-code-baseline.json. Deleting dead code is always allowed; the check
// reports baseline entries that no longer reproduce so the baseline can shrink in
// the same change. Boundary exceptions (public plugin contracts, desktop bridge
// contract types, exports consumed only by tests) are enumerated explicitly rather
// than suppressed in knip configuration so every acceptance is visible in one place.

const BASELINE_PATH = "scripts/dead-code-baseline.json";

const run = (): string => {
	// `--no-exit-code` makes a completed Knip report exit zero even when it contains
	// findings. Any nonzero execution is therefore an analysis/tooling failure and
	// must fail closed instead of being parsed as trustworthy report data.
	return execFileSync(
		"pnpm",
		[
			"exec",
			"knip",
			"--config",
			"knip.json",
			"--reporter",
			"json",
			"--include",
			// Knip excludes cycle analysis unless every desired issue type is requested
			// explicitly. Keep the ratchet broad instead of adding only `--cycles`,
			// which would narrow the report to cycles alone. Do not request `unlisted`
			// here: CLI inclusion overrides the repository rule that intentionally
			// disables that dependency-policy lane.
			"files,subpaths,dependencies,unresolved,exports,nsExports,types,nsTypes,enumMembers,namespaceMembers,duplicates,catalog,catalogReferences,cycles",
			"--no-exit-code",
		],
		{
			encoding: "utf-8",
			maxBuffer: 64 * 1024 * 1024,
			shell: process.platform === "win32",
		},
	);
};

type Finding = { kind: string; file: string; name: string };

const collect = (report: {
	issues?: Array<Record<string, unknown> & { file?: string }>;
}): Finding[] => {
	const findings: Finding[] = [];
	for (const issue of report.issues ?? []) {
		const file = typeof issue.file === "string" ? issue.file : "";
		for (const [kind, entries] of Object.entries(issue)) {
			if (kind === "file" || kind === "owners" || !Array.isArray(entries))
				continue;
			for (const entry of entries as Array<
				{ name?: string } | Array<{ name?: string }>
			>) {
				if (Array.isArray(entry)) {
					// Duplicate/cycle findings are groups. Represent the whole deterministic
					// group so adding or removing a member changes the finding instead of
					// silently passing through the ratchet.
					const names = entry.map((item) => item.name ?? "").sort();
					findings.push({ kind, file, name: names.join("+") });
				} else if (kind === "files") {
					findings.push({ kind: "file", file: entry.name ?? "", name: "" });
				} else {
					findings.push({ kind, file, name: entry.name ?? "" });
				}
			}
		}
	}
	return findings;
};

const key = (finding: Finding) =>
	`${finding.kind}|${finding.file}|${finding.name}`;

const report = JSON.parse(run()) as { issues?: Array<Record<string, unknown>> };
const findings = collect(report as never);
const grouped = JSON.parse(readFileSync(BASELINE_PATH, "utf-8")) as Record<
	string,
	string[]
>;
const baseline: string[] = Object.values(grouped).flat();
const accepted = new Set(baseline);

const unexpected = findings.filter((finding) => !accepted.has(key(finding)));
const current = new Set(findings.map(key));
const stale = baseline.filter((entry) => !current.has(entry));

for (const finding of unexpected) {
	console.error(
		`NEW dead-code finding: ${finding.kind} ${finding.name ? `'${finding.name}' ` : ""}in ${finding.file}`,
	);
}
if (stale.length > 0) {
	console.log(
		"Baseline entries that no longer reproduce (shrink the baseline in this change):\n" +
			stale.join("\n"),
	);
}
if (unexpected.length > 0) {
	console.error(
		"\n" +
			unexpected.length +
			" new dead-code finding(s). Either the export/file is genuinely dead — delete it or drop the export — or it is an intentional boundary export, in which case add it to " +
			BASELINE_PATH +
			" with a reason in the same change.",
	);
	process.exit(1);
}
console.log(
	`Dead-code ratchet passed: ${findings.length} finding(s), all covered by the reviewed baseline (${baseline.length} entries).`,
);
