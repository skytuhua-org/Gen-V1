# Revised-tree native acceptance receipt — issue #1322

Execution date: 2026-12-12. Executor: devin-wincloud-acdab1 session testing agent, recorded run.
Tree: power-keeper surface byte-identical to `origin/main` `34e9574b35a2bd4c603d9e7d7a16d9460aed2d01` (verified via `git diff -G"keepAwake|powerSaveBlocker|powerActivity|power-keeper"` empty against the tested checkout `deafe63a530adaa364bc492689ee0448dfbc65ca`).

This receipt supersedes the pre-recovery receipt for the merged implementation. Scope: real dev-mode Electron on Windows Server 2022 with isolated real backend/data directories. Not a packaged-installer run; Store fixtures supplied work state at the Store layer rather than a real model/provider (accepted plan limitation); the exact one-minute standby-timeout premise is not verifiable on modern-standby hardware (the traditional standby subgroup GUID does not exist), though the 75-second wall-clock check elapsed in 75002ms still holding with no suspend gap.

## Result: all product-facing checks pass

| Check | Result | Evidence |
| --- | --- | --- |
| Real Electron boots with real backend, isolated data | pass | recording |
| Both keep-awake rows visible in Settings | pass | settings-power-*.png |
| Holding status copy `A task run is keeping this PC awake.` | pass | settings-power-holding-*.png |
| Native hold: electron.exe under `powercfg -requests` EXECUTION | pass | powercfg-tasks-holding.txt |
| Preference off while app runs: `EXECUTION: None` | pass | powercfg-tasks-released.txt |
| Task completion releases hold (557ms) | pass | power-native-results.json |
| Stopping live work releases hold (544ms) | pass | power-native-results.json |
| Armed schedule + schedules preference holds with reason `schedules` | pass | power-native-results.json |
| Pausing schedule releases | pass | power-native-results.json |
| Schedules switch disabled during task hold, exact helper text | pass | settings-power-holding-*.png |
| Backend kill: no Electron execution request in all 30 samples over 6s | pass | powercfg-backend-kill-samples.json |
| Backend restart sweeps dead run, final `off` + `EXECUTION: None` | pass | powercfg-backend-restart-final.txt |
| Quit while holding exits process (process death clears OS state) | pass | power-native-results.json |
| Reduced-motion disables the holding pulse (`animationName=none`) | pass | power-settings-results.json |
| 75s elapsed still holding, no suspend gap | pass w/ caveat | standby-timeout premise not verifiable on modern-standby hardware |

Unlike the pre-recovery receipt, `powercfg -requests` did not require elevation here and successfully enumerated the OS execution request — the native evidence is direct rather than inferred.

## Harness notes

The legacy `scripts/verify-power-keeper.ts` carries four revision incompatibilities on current main and cannot run as-is: its backend-process matcher hardcodes the original worktree id, its `backgroundWakeup` fixture predates the v6 durable-wakeup schema, its thread fixture owner no longer satisfies durable workspace validation, and its Settings entry selector predates the current `App controls → Settings` navigation. The acceptance therefore ran with temporary corrected harness copies (archived outside the repository). The single legacy-harness failure in this run is the stale Settings-navigation screenshot step — a harness defect, not a product defect; the focused real-Electron UI harness captured all Settings evidence and passed all 5 focused checks.
