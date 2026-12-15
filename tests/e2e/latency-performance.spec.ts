import { test, expect } from "../host-fixture.ts";
import { measureLatency } from "./latency-measurement.ts";

// Scheduled performance lane (#3764): wall-clock p95 qualification, separated
// from correctness gating. These budgets are performance thresholds, not
// functional deadlines — shared CI runner load must never fail an otherwise
// functional merge, and a functionality failure must never be demoted to an
// informational metric (functional assertions stay in the gate-lane
// latency.spec.ts). The emitted report records the hardware inventory, runtime
// and scaled targets so runs stay comparable across runner classes.
//
// Threshold changes require a reviewed PR naming the exact budget change, with
// matched-run p95 evidence on a comparable runner class attached to the review;
// the CI scaling factors (budgetScale x1.5, event/spec x2 under process.env.CI)
// are part of the threshold contract and change only through the same review.
test("qualifies local, committed-event and specification latency against the documented p95 budgets",async({page,host},info)=>{
 const {report,backendPhaseEditCommands}=await measureLatency(page,host,info);
 expect(backendPhaseEditCommands,"backend samples must not overlap disclosure persistence").toEqual([]);
 expect(report.p95.localMs).toBeLessThan(report.targets.localMs);
 expect(report.p95.acceptedEventToVisibleMs).toBeLessThan(report.targets.acceptedEventToVisibleMs);
 expect(report.p95.committedSpecToVisibleMs).toBeLessThan(report.targets.committedSpecToVisibleMs);
});
