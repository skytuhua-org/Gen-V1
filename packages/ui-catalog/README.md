# Trusted UI catalog

Catalog version `1.0.0` exposes 32 components through `CAPABILITIES: Capability[]`, `CATALOG_VERSION`, `SURFACE_LIMITS`, and `validateSurface(spec: unknown): void`. Each capability has `name`, `category`, `description`, `props` (strict JSON Schema) and `example` (valid props). Admission throws `HarnessError("INVALID_SURFACE", ...)`; the host may normalize that wire code to `INVALID_SPEC`. `ui_discover({details:true})` returns these schemas and examples.

The trusted frontend registry follows these exact props. No arbitrary styles, HTML, executable expressions or unknown props are admitted. All content strings are literal. Markdown disables raw HTML and filters unsafe link destinations. Image `src` only accepts HTTP(S) without credentials; granted images can instead use `resourceId` and the host's authenticated resource endpoint.

| Component | Props |
| --- | --- |
| Stack | `gap?: none/xs/sm/md/lg`, `align?: start/center/end/stretch`, `label?` |
| Grid | `columns?: 1..6`, `gap?` |
| Split | `ratio?: 0.1..0.9`, `gap?` |
| Tabs | `labels: string[]` (unique by exact string equality), `stateKey: string`, `statusBinding?` |
| Panel | `title?`, `description?`, `align?: start/center` |
| Disclosure | `title`, `text?`, `stateKey`, `defaultOpen?: boolean`, `dataBinding?`, `onOpenActionId?`, `payload?`, `payloadFromState?` |
| Text | `text`, `tone?: default/muted/success/warning/danger`, `size?: sm/md/lg` |
| Markdown | `text?`, `dataBinding?` |
| Metric | `label`, `value?: string/number`, `dataBinding?`, `unit?` |
| Progress | `value?: nonnegative number`, `max?: positive number`, `label?`, `dataBinding?` |
| Timeline | `rowsBinding` |
| Table | `rowsBinding`, `columns: {key,label,type?}[]`, `caption?`, `stateKey?`, `rowKey?`, `changesBinding?` |
| Chart | `rowsBinding`, `kind: bar/line/scatter`, `xKey`, `yKey`, `title?` |
| Tree | `rowsBinding` |
| Form | `title?`, `actionId`, `submitLabel?`, `payload?: object`, `payloadFromState?: {payloadKey: stateKey}`, `clearOnSuccess?` |
| Input | `stateKey`, `label`, `inputType?: text/number/email/date/textarea`, `placeholder?`, `required?: boolean` |
| Select | `stateKey`, `label`, `options: {label,value}[]` (string values) |
| Toggle | `stateKey`, `label`, `required?`, `disabled?` |
| Button | `label`, `actionId`, `disabled?`, `tone?: default/primary/danger`, `payload?: object`, `payloadFromState?: {payloadKey: stateKey}` |
| Code | `code?`, `language?`, `dataBinding?` |
| Diff | `before?`, `after?`, `diff?`, `content?`, `language?`, `dataBinding?` |
| Document | `text?`, `dataBinding?`, `resourceId?`, `resourcePath?`, `title?`, `linkLabel?`, `download?` |
| Image | `src?`, `resourceId?`, `alt` |
| ChoiceList | `stateKey`, `label`, `options: {value,label,description?,detail?,disabled?}[]`, `custom?`, `required?`, `disabled?` |
| Steps | `stateKey`, `steps: {key,label,description?}[]`, `defaultStep?` |
| Status | `dataBinding?` or `label` + `status`; `detail?`, `presentation?: inline/receipt` |
| Diagnostics, Pipeline | Source-bound development inspectors; strict props/data in `software-development.ts` |
| ImageCompare | Granted before/after images with persistent comparison state; `image-compare.ts` |
| Comparison | Source-backed side-by-side comparison; `everyday.ts` |
| ArchitectureCanvas, TraceWaterfall | Source-bound architecture schematics and trace waterfalls; `work-objects.ts` |

`stateKey` is a bare persistent field name, such as `selectedRows` or `faqOpen`; the frontend maps it to `/values/<stateKey>`. Keys start with a letter/underscore and contain up to 128 letters, digits, underscores or hyphens; `__proto__`, `prototype` and `constructor` are denied. Do not put `/values/` in the prop. Choices, step navigation, disclosures and table selections are local state interactions and require no model call. Table `rowKey` identifies a field in each bound row, defaulting to `id`. Tabs store the selected label and retain panels mounted when switching. Steps stores the stable step key and also retains its panels; navigation is not proof of task completion.

Only `Stack`, `Grid`, `Split`, `Tabs`, `Panel`, `Disclosure`, `Form` and `Steps` take `children`. When present, `Tabs` children must match `labels`, and `Steps` children must match `steps`. Graph admission permits 200 nodes, depth 12 (root counts as 1), and 128 KiB of UTF-8 JSON. Unknown types/props, dangling references, cycles including disconnected cycles, and unreachable nodes are rejected. Shared children count toward the deepest path correctly.

Saved conversations containing removed components still open safely: the renderer displays the title, `"This view is no longer available."`, a closed `"Show data"` disclosure with the bound data as formatted JSON when present, and any still-supported children of a removed layout.

## Task-specific examples

Detail discovery includes at most two relevant `compositionExamples` alongside the requested component schemas. The index remains small and omits them. Each example is a bounded trusted `SurfaceSpec` demonstrating an arrangement, not a full-screen template or a production scenario router.
