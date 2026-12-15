import { test, expect } from "../host-fixture.ts";
import { measureLatency, LATENCY_EVENT_SAMPLES, LATENCY_SPEC_SAMPLES, LATENCY_LOCAL_SAMPLES } from "./latency-measurement.ts";

// Gate lane: functional correctness only (#3764). This spec proves the measured
// pipeline is functionally correct — every committed event and specification
// patch becomes visible and backend disclosure persistence never overlaps the
// timed commits — without asserting wall-clock budgets. Completion itself is a
// functional deadline: a stalled event or render hangs the await and fails the
// test by timeout. The p95 performance thresholds live in
// latency-performance.spec.ts in the scheduled performance lane; the emitted
// report remains attached here for diagnostics but is informational in gate.
test("committed events and specifications become visibly rendered without backend phase overlap",async({page,host},info)=>{
 const {report,backendPhaseEditCommands}=await measureLatency(page,host,info);
 expect(backendPhaseEditCommands,"backend samples must not overlap disclosure persistence").toEqual([]);
 expect(report.samples.eventToVisible,"every committed event sample became visible").toHaveLength(LATENCY_EVENT_SAMPLES);
 expect(report.samples.specToVisible,"every committed specification sample became visible").toHaveLength(LATENCY_SPEC_SAMPLES);
 expect(report.samples.local,"every local disclosure sample settled").toHaveLength(LATENCY_LOCAL_SAMPLES);
});
