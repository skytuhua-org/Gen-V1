from copy import deepcopy
import json
from pathlib import Path
import sys

root = Path.cwd()
sys.path[:0] = [str(root / ".harness-hermes-python-deps"), str(root / "third-party/hermes-agent/upstream")]
from agent.acp_client import _format_messages_as_prompt

def envelope(label):
    marker = {"inputId": f"outer-input-{label}", "inputIds": [f"outer-input-{label}"], "threadId": "outer-thread-fixture", "runId": "outer-run-fixture", "epoch": 1}
    semantic = {"prompt": "Preserve the factual constraint. Unicode 日本語.", "resources": []}
    return "[harness-input:v1] " + json.dumps(marker, separators=(",", ":")) + "\n" + json.dumps(semantic, ensure_ascii=False, separators=(",", ":"))

messages = [
    {"role": "system", "content": "Keep established approvals and preserve sources."},
    {"role": "user", "content": envelope("a")},
    {"role": "assistant", "content": "Planned an approved read."},
    {"role": "tool", "content": "The exact synthetic fixture result."},
]
tools = [
    {"type": "function", "function": {"name": "fixture_read", "description": "Read only the permitted fixture", "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]}}},
    {"type": "function", "function": {"name": "fixture_discover", "description": "Discover currently authorized reads", "parameters": {"type": "object", "properties": {}}}},
]
def render(messages_, tools_=tools):
    return _format_messages_as_prompt(messages_, model="gpt-4", tools=tools_, tool_choice="auto")

outer = deepcopy(messages)
outer[1]["content"] = envelope("b")
role = deepcopy(messages)
role[1]["role"] = "assistant"
schema = deepcopy(tools)
schema[0]["function"]["parameters"]["properties"]["path"]["minLength"] = 1
instruction = deepcopy(messages)
instruction[0]["content"] += " Require exact revisions."
cases = {"base": render(messages), "outerInput": render(outer), "role": render(role), "schema": render(messages, schema), "instruction": render(instruction)}
Path(sys.argv[1]).write_text(json.dumps(cases, ensure_ascii=False), encoding="utf-8")
