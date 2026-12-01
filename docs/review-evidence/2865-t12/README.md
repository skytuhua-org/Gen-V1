# T12 offline prefix verification

The evidence commit adds a fixture to the source composition and leaves runtime code unchanged. It captures the installed Pi SDK's serialized OpenAI Responses request at the injected fetch boundary, with an inert fixture key and a scripted response. The retained Hermes formatter produces the synthetic role-label and tool-schema cases. The fixture also checks durable input history and cancellation. Claude is qualified at SDK submission in the T11 receipt. Gemini and Cursor retain canonical input.

From the evidence commit, install the repository's pinned dependencies and expose CPython 3.14 with the hash-locked Hermes wheels in `.harness-hermes-python-deps`. Set `PYTHON314` to that interpreter. Use fresh paths for the outputs.

```sh
fixture_dir=$(mktemp -d)
"$PYTHON314" -I -S -B docs/review-evidence/2865-t12/prefix-cases.py "$fixture_dir/cases.json"
pnpm build:widgets
GEN_TEST_PREFIX_CASES="$fixture_dir/cases.json" \
  GEN_TEST_PREFIX_REPORT="$fixture_dir/report.json" \
  GEN_TEST_PREFIX_CONTENT="$fixture_dir/synthetic-content.json" \
  pnpm exec vitest run tests/pi-prompt-projection.test.ts tests/official-prompt-projection.test.ts tests/hermes-acp-server.test.ts tests/hermes-broker.test.ts tests/native-context-projection.test.ts tests/context-contract-preservation-v6.test.ts --maxWorkers=1
"$PYTHON314" -I -S -B tests/hermes_source_contract.py -v
```

The report records the captured byte lengths and hashes, ordered message segments, first difference offsets, and whether cache keys matched. Fresh fixture storage and SDK session IDs affect some raw hashes. Reproduce byte lengths and the assertions for the controls and exact leading messages. For local user-text estimates, apply `len(tiktoken.encoding_for_model("gpt-4").encode_ordinary(text))` to each emitted synthetic content segment with tiktoken 0.12.0 and the hash-verified `cl100k_base` encoding in the report. The projection leaves the outer Hermes input marker, dynamic system working directory, and SDK cache key in place. Live cache economics, actual model usage, and provider-side account isolation require independent authorization and measurements.
