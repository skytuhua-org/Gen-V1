"""Scripted ACP integration: original Hermes executes, with no inference or credentials."""
from __future__ import annotations

import json
import re
import hashlib
import importlib.util
import os
from pathlib import Path
import queue
import subprocess
import sys
import tempfile
import threading
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
WORKER = ROOT / "packages/runtime-hermes/worker.py"
sys.dont_write_bytecode = True


def json_member(text: str, key: str, value: object) -> bool:
    return re.search(r'"' + re.escape(key) + r'"\s*:\s*' + re.escape(json.dumps(value)), text) is not None


def scripted_acp() -> None:
    for line in sys.stdin:
        msg = json.loads(line)
        method = msg.get("method")
        result = {}
        if method == "initialize":
            result = {"protocolVersion": 1, "agentCapabilities": {}}
        elif method == "session/new":
            result = {"sessionId": "fixture", "models": {"currentModelId": "fixture-model", "availableModels": [{"modelId": "fixture-model", "name": "Fixture"}]}}
        elif method == "session/prompt":
            prompt = msg["params"]["prompt"][0]["text"]
            # A separate process is started for every completion: inspect source history.
            if "You are running as Hermes' background skill CURATOR." in prompt and "curator-source" in prompt:
                if "Patched SKILL.md in skill 'curator-source'" in prompt:
                    content = "Curator source review completed."
                elif json_member(prompt, "success", False):
                    content = "Curator fixture failed."
                elif "CURATOR_ORIGINAL_PROCEDURE" in prompt:
                    content = '<tool_call>' + json.dumps({"id": "curator-patch", "type": "function", "function": {"name": "skill_manage", "arguments": json.dumps({"action": "patch", "name": "curator-source", "old_string": "CURATOR_ORIGINAL_PROCEDURE", "new_string": "Read the original skill before applying a verified patch."})}}) + '</tool_call>'
                else:
                    content = '<tool_call>' + json.dumps({"id": "curator-view", "type": "function", "function": {"name": "skill_view", "arguments": json.dumps({"name": "curator-source"})}}) + '</tool_call>'
            elif "ALIAS_POLICY_FIXTURE" in prompt:
                if "Skill is disabled or protected by the host" in prompt:
                    content = "Alias policy retained."
                else:
                    content = '<tool_call>' + json.dumps({"id": "alias-patch", "type": "function", "function": {"name": "skill_manage", "arguments": json.dumps({"operations": [{"action": "patch", "name": "folder-name", "old_string": "Original.", "new_string": "Changed."}]})}}) + '</tool_call>'
            elif "HOST_GATE_FIXTURE" in prompt:
                if json_member(prompt, "gate", "released"):
                    content = "Steer reached original source." if "steer-original" in prompt else "Host gate released."
                else:
                    content = '<tool_call>' + json.dumps({"id": "host-gate", "type": "function", "function": {"name": "tool_call", "arguments": json.dumps({"calls": [{"name": "host_gate", "arguments": {}}]})}}) + '</tool_call>'
            elif "AUTO_SKILL_FIXTURE" in prompt and "Review the conversation above and update the skill library." in prompt and not json_member(prompt, "success", True):
                skill = "---\nname: auto-source\ndescription: Reuse verified source-backed workflows.\n---\n\n# Source-backed workflows\n\nRun the original source and retain its behavior.\n"
                content = '<tool_call>' + json.dumps({"id": "auto-create", "type": "function", "function": {"name": "skill_manage", "arguments": json.dumps({"operations": [{"action": "create", "name": "auto-source", "content": skill}]})}}) + '</tool_call>'
            elif "M04_EXPOSURE_FIXTURE" in prompt:
                direct = '"name": "m04_direct_fixture"' in prompt
                deferred = '"name": "m04_deferred_fixture"' in prompt
                content = "M04 visibility: direct=" + str(int(direct)) + ", deferred=" + str(int(deferred))
            elif "M04_INSTRUCTION_FIXTURE" in prompt:
                first = "M04_INSTRUCTION_ONE_SENTINEL" in prompt
                second = "M04_INSTRUCTION_TWO_SENTINEL" in prompt
                content = "Project instructions: first=" + str(int(first)) + ", second=" + str(int(second))
            elif "SCOPED_RECEIPT_FIXTURE" in prompt:
                content = "receipt sees original=" + str(int("SCOPED_WRITE_FIXTURE" in prompt))
            elif "SCOPED_WRITE_LOOP_FIXTURE" in prompt:
                if "scoped-read-result" in prompt:
                    content = '<tool_call>' + json.dumps({"id": "scoped-prepare-loop", "type": "function", "function": {"name": "file_replace_prepare", "arguments": json.dumps({"resourceId": "project", "path": "src/solve.mjs", "content": "fixed", "expectedSha256": "before"})}}) + '</tool_call>'
                else:
                    content = '<tool_call>' + json.dumps({"id": "scoped-read-loop", "type": "function", "function": {"name": "repository_read", "arguments": json.dumps({"resourceId": "project", "path": "src/solve.mjs"})}}) + '</tool_call>'
            elif "SCOPED_TEST_LOOP_FIXTURE" in prompt:
                content = '<tool_call>' + json.dumps({"id": "scoped-test-loop", "type": "function", "function": {"name": "repository_test_prepare", "arguments": json.dumps({"resourceId": "project", "testFile": "tests/public.test.mjs"})}}) + '</tool_call>'
            elif "SCOPED_WRITE_FIXTURE" in prompt:
                if "scoped-prepare-result" in prompt:
                    content = "unexpected scoped final"
                elif "scoped-read-result" in prompt:
                    content = '<tool_call>' + json.dumps({"id": "scoped-prepare", "type": "function", "function": {"name": "file_replace_prepare", "arguments": json.dumps({"resourceId": "project", "path": "src/solve.mjs", "content": "fixed", "expectedSha256": "before"})}}) + '</tool_call>'
                else:
                    content = '<tool_call>' + json.dumps({"id": "scoped-read", "type": "function", "function": {"name": "repository_read", "arguments": json.dumps({"resourceId": "project", "path": "src/solve.mjs"})}}) + '</tool_call>'
            elif "STREAM_REASONING_FIXTURE" in prompt:
                content = ""
                for part in ("<thi", "nk>private reasoning</think>", "public answer"):
                    print(json.dumps({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "fixture", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": part}}}}), flush=True)
            elif "STREAM_SPLIT_FIXTURE" in prompt:
                content = ""
                for part in ("Hel", "lo", " streamed"):
                    print(json.dumps({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "fixture", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": part}}}}), flush=True)
            elif "PLAIN_LANE_SHAPE_FIXTURE" in prompt:
                content = json.dumps({
                    "identity": "Hermes Agent inside Generative Harness" in prompt,
                    "help": "Hermes configuration or troubleshooting" in prompt,
                    "profile": "Active isolated Hermes profile" in prompt,
                    "timestamp": "Conversation started:" in prompt,
                    "acpPreamble": "active ACP agent backend" in prompt,
                    "toolContract": "Available tools (OpenAI function schema)." in prompt or "Tools; emit only <tool_call>" in prompt,
                    "compactToolContract": "Tools; emit only <tool_call>" in prompt,
                    "compactToolSchema": "host_gate(path:string; edits:{find:string len1..100000; replace:string len<=100000}[] items1..100): A fixture gate" in prompt,
                    "compactConstraintSchema": "repository_search(query:string len<=200; caseSensitive?:bool; maxMatches?:int 1..100; path?:string)" in prompt,
                    "verboseToolSchema": '"name": "host_gate"' in prompt or '"name":"host_gate"' in prompt,
                    "stableContinuationHeader": "Conversation transcript (continue from the latest user request):" in prompt,
                    "trailingContinuationInstruction": prompt.rstrip().endswith("Continue the conversation from the latest user request."),
                    "system": "plain lane system" in prompt,
                    "user": "PLAIN_LANE_SHAPE_FIXTURE" in prompt,
                })
            elif "PLAIN_REPLY_ONLY" in prompt:
                content = "A plain source reply."
            elif json_member(prompt, "success", True):
                content = "Original Hermes executed the skill tool."
            else:
                skill = "---\nname: verified-source\ndescription: A source execution fixture.\nmetadata:\n  retained: true\n---\n\n# Verified\n\nUse the verified process.\n"
                content = '<tool_call>' + json.dumps({"id": "fixture-create", "type": "function", "function": {"name": "skill_manage", "arguments": json.dumps({"operations": [{"action": "create", "name": "verified-source", "content": skill}]})}}) + '</tool_call>'
            print(json.dumps({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "fixture", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": content}}}}), flush=True)
            result = {"stopReason": "end_turn"}
        if "id" in msg:
            print(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": result}), flush=True)


class ACPStreamParserFixture(unittest.TestCase):
    def setUp(self):
        sys.path.insert(0, str(ROOT / ".harness-hermes-python-deps"))
        sys.path.insert(0, str(ROOT / "third-party/hermes-agent/upstream"))
        spec = importlib.util.spec_from_file_location("acp_stream_parser_fixture", WORKER)
        self.worker_module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.worker_module)
        from agent.acp_openai_bridge import extract_tool_calls_from_text
        self.extract = extract_tool_calls_from_text

    def parse(self, parts):
        parser = self.worker_module.ACPStreamParser(self.extract)
        out = []
        for part in parts:
            out.extend(parser.feed(part))
        out.extend(parser.flush())
        return out

    def test_split_xml_tool_call_never_streams_protocol_text(self):
        raw = 'hel<tool_call>{"id":"x","type":"function","function":{"name":"skill_view","arguments":"{\\"name\\":\\"s\\"}"}}</tool_call> after'
        pieces = [raw[index:index + 3] for index in range(0, len(raw), 3)]
        out = self.parse(pieces)
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'hel after')
        calls = [value for kind, value in out if kind == 'tool_call']
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].function.name, 'skill_view')
        self.assertNotIn('<tool_call>', ''.join(str(value) for _kind, value in out))

    def test_bare_json_tool_call_is_typed_and_normal_json_is_public_after_completion(self):
        call = '{"id":"x","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        out = self.parse(['pre ', call[:20], call[20:], ' post'])
        self.assertEqual([kind for kind, _value in out], ['text', 'tool_call', 'text'])
        normal = self.parse(['normal {"a":', '1} post'])
        self.assertEqual(''.join(value for kind, value in normal if kind == 'text'), 'normal {"a":1} post')

    def test_unterminated_tool_protocol_is_withheld_not_rendered(self):
        out = self.parse(['safe <tool_call>{"id":"x"'])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'safe ')
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])
        bare = self.parse(['safe {"id":"x","type":"function","function":{"name":"skill_view"'])
        self.assertEqual(''.join(value for kind, value in bare if kind == 'text'), 'safe ')
        malformed = self.parse(['{"id":"x","type":"function","function":{"name":7,"arguments":"{}"}}'])
        self.assertEqual(''.join(value for kind, value in malformed if kind == 'text'), '')
        self.assertFalse([value for kind, value in malformed if kind == 'tool_call'])

    def test_incremental_prose_with_ordinary_braces_streams_before_eof(self):
        parser = self.worker_module.ACPStreamParser(self.extract)
        out = parser.feed('if (x) {')
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'if (x) ')
        out.extend(parser.feed('x}'))
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'if (x) {x}')
        self.assertEqual(parser.flush(), [])

    def test_template_braces_stream_without_waiting_for_eof(self):
        parser = self.worker_module.ACPStreamParser(self.extract)
        out = parser.feed('template {na')
        out.extend(parser.feed('me} done'))
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'template {name} done')
        self.assertEqual(parser.flush(), [])

    def test_ordinary_brace_text_does_not_hide_a_later_bare_tool_call(self):
        call = '{"id":"x","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        out = self.parse(['ordinary {name} ', call[:24], call[24:], ' after'])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'ordinary {name}  after')
        self.assertEqual(len([value for kind, value in out if kind == 'tool_call']), 1)

    def test_protocol_buffer_cap_still_rejects_oversized_unterminated_input(self):
        parser = self.worker_module.ACPStreamParser(self.extract)
        with self.assertRaisesRegex(ValueError, 'bounded limit'):
            parser.feed('{"id":"' + ('x' * (1024 * 1024)))

    def test_terminal_complete_tool_json_recovers_missing_close_delimiter(self):
        body = json.dumps({"id": "x", "type": "function", "function": {"name": "repository_read", "arguments": json.dumps({"path": "scenario.json"})}})
        out = self.parse(['safe <tool_call>' + body])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'safe ')
        calls = [value for kind, value in out if kind == 'tool_call']
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].function.name, 'repository_read')
        self.assertEqual(calls[0].function.arguments, '{"path": "scenario.json"}')

    def test_final_tool_json_recovers_unambiguous_missing_object_closers(self):
        body = json.dumps({"id": "x", "type": "function", "function": {"name": "file_patch_prepare", "arguments": {"path": "src/index.mjs", "edits": [{"find": "old", "replace": "new"}]}}})
        missing_closers = body[:-2]
        closed = self.parse(['safe <tool_call>' + missing_closers + '</tool_call>after'])
        closed_calls = [value for kind, value in closed if kind == 'tool_call']
        self.assertEqual(len(closed_calls), 1)
        self.assertEqual(closed_calls[0].function.name, 'file_patch_prepare')
        self.assertEqual(json.loads(closed_calls[0].function.arguments)['edits'][0]['replace'], 'new')
        self.assertEqual(''.join(value for kind, value in closed if kind == 'text'), 'safe after')
        unclosed_delimiter = self.parse(['safe <tool_call>' + missing_closers])
        unclosed_calls = [value for kind, value in unclosed_delimiter if kind == 'tool_call']
        self.assertEqual(len(unclosed_calls), 1)
        self.assertEqual(unclosed_calls[0].function.name, 'file_patch_prepare')
        embedded_body = json.dumps({"id": "x", "type": "function", "function": {"name": "file_replace_prepare", "arguments": {"path": "src/index.mjs", "content": "literal </tool_call> text"}}})
        embedded = self.parse(['safe <tool_call>' + embedded_body[:-2] + '</tool_call>after'])
        embedded_calls = [value for kind, value in embedded if kind == 'tool_call']
        self.assertEqual(len(embedded_calls), 1)
        self.assertIn('literal </tool_call> text', json.loads(embedded_calls[0].function.arguments)['content'])
        self.assertEqual(''.join(value for kind, value in embedded if kind == 'text'), 'safe after')

    def test_missing_close_delimiter_does_not_recover_malformed_or_nonterminal_json(self):
        valid = json.dumps({"id": "x", "type": "function", "function": {"name": "repository_read", "arguments": "{}"}})
        nonterminal = self.parse(['safe <tool_call>' + valid + ' trailing'])
        self.assertEqual(''.join(value for kind, value in nonterminal if kind == 'text'), 'safe ')
        self.assertFalse([value for kind, value in nonterminal if kind == 'tool_call'])
        missing_value = self.parse(['safe <tool_call>' + valid[:valid.index('"arguments"')] + '"arguments":'])
        self.assertEqual(''.join(value for kind, value in missing_value if kind == 'text'), 'safe ')
        self.assertFalse([value for kind, value in missing_value if kind == 'tool_call'])
        invalid_call = valid.replace('"repository_read"', '7')
        malformed = self.parse(['safe <tool_call>' + invalid_call])
        self.assertEqual(''.join(value for kind, value in malformed if kind == 'text'), 'safe ')
        self.assertFalse([value for kind, value in malformed if kind == 'tool_call'])

    def test_missing_close_delimiter_rejects_wrapped_tool_call_envelopes(self):
        call = {"id": "x", "type": "function", "function": {"name": "repository_read", "arguments": "{}"}}
        for body in (json.dumps([call]), json.dumps({"tool_calls": [call]})):
            out = self.parse(['safe <tool_call>' + body])
            self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'safe ')
            self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_tool_example_inside_quoted_replacement_does_not_break_xml_call(self):
        example = '<tool_call>{"id":"demo","type":"function","function":{"name":"example","arguments":"{}"}}</tool_call>'
        arguments = json.dumps({"path": "src/solve.mjs", "content": "replace with " + example})
        body = json.dumps({"id": "x", "type": "function", "function": {"name": "file_replace_prepare", "arguments": arguments}})
        for close in ('', '</tool_call>'):
            out = self.parse(['safe <tool_call>' + body + close])
            self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'safe ')
            calls = [value for kind, value in out if kind == 'tool_call']
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0].function.name, 'file_replace_prepare')
            self.assertEqual(calls[0].function.arguments, arguments)

    def test_tag_prefix_inside_incomplete_json_string_is_not_dropped(self):
        out = self.parse(['ordinary {"a":"<', '", "b":1} after'])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'ordinary {"a":"<", "b":1} after')

    def test_close_delimiter_inside_quoted_tool_argument_does_not_end_the_call(self):
        body = json.dumps({"id": "x", "type": "function", "function": {"name": "skill_view", "arguments": json.dumps({"value": "</tool_call>"})}})
        raw = 'before <tool_call>' + body + '</tool_call> after'
        pieces = [raw[index:index + 5] for index in range(0, len(raw), 5)]
        out = self.parse(pieces)
        calls = [value for kind, value in out if kind == 'tool_call']
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].function.arguments, '{"value": "</tool_call>"}')
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'before  after')

    def test_ordinary_json_function_key_remains_public_text(self):
        raw = 'result {"function":{"nested":true},"value":1} done'
        out = self.parse([raw[:18], raw[18:]])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), raw)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_nested_tool_call_json_example_remains_public_across_chunks(self):
        nested = json.dumps({"id": "nested", "type": "function", "function": {"name": "skill_view", "arguments": "{}"}})
        raw = 'example {"outer":' + nested + '} done'
        pieces = [raw[index:index + 7] for index in range(0, len(raw), 7)]
        out = self.parse(pieces)
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), raw)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_nested_function_json_example_without_id_remains_public_across_chunks(self):
        nested = json.dumps({"function": {"name": "skill_view", "arguments": "{}"}})
        raw = 'example {"outer":' + nested + '} done'
        pieces = [raw[index:index + 5] for index in range(0, len(raw), 5)]
        out = self.parse(pieces)
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), raw)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_bare_tool_call_after_invalid_brace_prose_in_same_chunk_is_not_lost(self):
        call = '{"id":"x","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        parser = self.worker_module.ACPStreamParser(self.extract)
        out = parser.feed('if (x) { then ' + call[:24])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'if (x) { then ')
        out.extend(parser.feed(call[24:]))
        self.assertEqual(len([value for kind, value in out if kind == 'tool_call']), 1)
        self.assertEqual(parser.flush(), [])

    def test_invalid_quoted_brace_example_streams_without_waiting_for_eof(self):
        parser = self.worker_module.ACPStreamParser(self.extract)
        out = parser.feed('example {"foo",')
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'example {"foo",')
        out.extend(parser.feed(' after'))
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'example {"foo", after')
        self.assertEqual(parser.flush(), [])

    def test_nested_tool_call_inside_trailing_comma_example_remains_public(self):
        nested = json.dumps({"id": "nested", "type": "function", "function": {"name": "skill_view", "arguments": "{}"}})
        raw = 'example {"outer":' + nested + ',} done'
        pieces = [raw[index:index + 7] for index in range(0, len(raw), 7)]
        out = self.parse(pieces)
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), raw)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_malformed_bare_protocol_envelope_is_withheld_as_protocol(self):
        malformed = '{"id":"x","type":"function","function":{"name":"skill_view","arguments":"{}"},}'
        out = self.parse([malformed + ' answer'])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' answer')
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_malformed_bare_function_envelope_without_id_is_withheld_as_protocol(self):
        malformed = '{"type":"function","function":{"name":"skill_view","arguments":"{}"},}'
        out = self.parse([malformed + ' answer'])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' answer')
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_malformed_bare_protocol_missing_colon_after_id_is_withheld(self):
        malformed = '{"id" "x","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        out = self.parse([malformed + ' answer'])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' answer')
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_malformed_bare_protocol_unquoted_type_value_is_withheld(self):
        malformed = '{"id":"x","type":function,"function":{"name":"skill_view","arguments":"{}"}}'
        out = self.parse([malformed + ' answer'])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' answer')
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_malformed_bare_protocol_missing_colon_before_type_value_is_withheld(self):
        malformed = '{"type" "function","function":{"name":"skill_view","arguments":"{}"}}'
        out = self.parse([malformed + ' answer'])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' answer')
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_javascript_type_identifier_example_remains_public(self):
        example = '{"type": functionName}'
        out = self.parse([example])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), example)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_split_open_function_identifier_example_is_released_once_disproven(self):
        example = '{"type": functionName, "note": "open example"\n'
        raw = example + 'explanation follows'
        cut = raw.index('fun') + 2
        out = self.parse([raw[:cut], raw[cut:]])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), raw)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_typescript_optional_function_key_example_remains_public(self):
        example = '{"type":"function","function"?: Handler}'
        out = self.parse([example])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), example)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_typescript_optional_function_key_with_comment_example_remains_public(self):
        example = '{"type":"function","function"/* optional */?: Handler}'
        out = self.parse([example])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), example)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_javascript_quoted_function_method_example_remains_public(self):
        example = '{"type":"function","function"(value) { return value; }}'
        out = self.parse([example])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), example)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_javascript_function_expression_value_example_remains_public(self):
        example = '{"type":"function","function": function(value) { return value; }}'
        out = self.parse([example])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), example)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_javascript_function_expression_with_comment_before_colon_remains_public(self):
        example = '{"type":"function","function"/* handler */: function(value) { return value; }}'
        out = self.parse([example])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), example)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_javascript_named_function_expression_value_example_remains_public(self):
        example = '{"type":"function","function": function handler(value) { return value; }}'
        out = self.parse([example])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), example)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_javascript_generator_function_expression_value_example_remains_public(self):
        example = '{"type":"function","function": function* handler(value) { return value; }}'
        out = self.parse([example])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), example)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_javascript_unicode_named_function_expression_value_example_remains_public(self):
        example = '{"type":"function","function": function gérer(value) { return value; }}'
        out = self.parse([example])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), example)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_javascript_function_expression_streamed_comment_example_remains_public(self):
        example = '{"type":"function","function": function /* leading note */ handler(value) { return value; }}'
        cut = example.index('/*') + 5
        out = self.parse([example[:cut], example[cut:]])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), example)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_malformed_bare_protocol_missing_function_key_is_withheld(self):
        for malformed in (
            '{"type":"function" , }',
            '{"id":"x","type":"function" , }',
        ):
            with self.subTest(malformed=malformed):
                out = self.parse([malformed + ' answer'])
                self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' answer')
                self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_malformed_bare_protocol_orphan_function_tail_is_withheld_across_chunks(self):
        malformed = '{"id":"x","type":"function" , } "function":{"name":"skill_view","arguments":"{}"}'
        piece_sets = [[malformed + ' answer']]
        piece_sets.append([malformed[index:index + 5] for index in range(0, len(malformed), 5)] + [' answer'])
        for pieces in piece_sets:
            with self.subTest(piece_count=len(pieces)):
                out = self.parse(pieces)
                self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' answer')
                self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_valid_bare_call_after_malformed_object_still_dispatches(self):
        malformed = '{"id":"x","type":"function" , }'
        valid = '{"id":"y","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        for pieces in ([malformed + ' ' + valid], [malformed, ' ' + valid], [malformed + ' ', valid]):
            with self.subTest(pieces=pieces):
                out = self.parse(pieces)
                self.assertEqual(len([value for kind, value in out if kind == 'tool_call']), 1)
                self.assertNotIn(valid, ''.join(value for kind, value in out if kind == 'text'))

    def test_prose_beginning_with_function_word_after_malformed_object_remains_public(self):
        malformed = '{"id":"x","type":"function" , }'
        for prose in (
            '"function" means ordinary prose',
            '"function": ordinary prose',
        ):
            with self.subTest(prose=prose):
                out = self.parse([malformed + ' ' + prose])
                self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' ' + prose)
                self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_orphan_function_tail_is_withheld_when_initial_close_ends_a_chunk(self):
        initial = '{"id":"x","type":"function" , }'
        tail = ' "function":{"name":"skill_view","arguments":"{}"}'
        out = self.parse([initial, tail + ' answer'])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' answer')
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_orphan_function_array_tail_never_dispatches_nested_bare_call(self):
        malformed = '{"id":"x","type":"function" , }'
        nested = '{"id":"y","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        for connector in (' "function":', ' , "function":'):
            with self.subTest(connector=connector):
                out = self.parse([malformed + connector + '[' + nested + '] answer'])
                self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' answer')
                self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_orphan_function_tail_mismatched_close_does_not_swallow_reply(self):
        malformed = '{"id":"x","type":"function" , }'
        tail = ' "function":{"name":"skill_view","arguments":["{}"}'
        valid = '{"id":"y","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        sample = malformed + tail + ' visible answer ' + valid
        for pieces in ([sample], [sample[:len(malformed) + 20], sample[len(malformed) + 20:]]):
            with self.subTest(piece_count=len(pieces)):
                out = self.parse(pieces)
                self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' visible answer ')
                self.assertEqual(len([value for kind, value in out if kind == 'tool_call']), 1)

    def test_mismatched_orphan_array_tail_still_suppresses_nested_call(self):
        malformed = '{"id":"x","type":"function" , }'
        nested = '{"id":"bad","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        valid = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        sample = malformed + ' "function":{"name":"skill_view","arguments":[{}}, ' + nested + '] visible answer ' + valid
        for pieces in ([sample], [sample[:len(malformed) + 20], sample[len(malformed) + 20:]]):
            with self.subTest(piece_count=len(pieces)):
                out = self.parse(pieces)
                self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' visible answer ')
                calls = [value for kind, value in out if kind == 'tool_call']
                self.assertEqual(len(calls), 1)
                self.assertEqual(calls[0].id, 'good')

    def test_orphan_function_object_unmatched_bracket_does_not_swallow_reply(self):
        malformed = '{"id":"x","type":"function" , }'
        tail = ' "function":{"name":"skill_view","arguments":"{}"]'
        valid = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        sample = malformed + tail + ' visible answer ' + valid
        out = self.parse([sample])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' visible answer ')
        calls = [value for kind, value in out if kind == 'tool_call']
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].id, 'good')

    def test_balanced_orphan_function_value_does_not_capture_comma_prose_or_valid_call(self):
        malformed = '{"id":"x","type":"function" , }'
        tail = ' "function":{"name":"skill_view","arguments":"{}"}'
        valid = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        for suffix, expected_text, expected_calls in ((', ordinary prose', ', ordinary prose', 0), (', ' + valid, ', ', 1)):
            with self.subTest(suffix=suffix):
                out = self.parse([malformed + tail + suffix])
                self.assertEqual(''.join(value for kind, value in out if kind == 'text'), expected_text)
                self.assertEqual(len([value for kind, value in out if kind == 'tool_call']), expected_calls)

    def test_quoted_reply_after_damaged_orphan_function_value_remains_public(self):
        malformed = '{"id":"x","type":"function" , }'
        tail = ' "function":{"name":"skill_view","arguments":["{}"}'
        valid = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        out = self.parse([malformed + tail + ' "quoted reply" ' + valid])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' "quoted reply" ')
        calls = [value for kind, value in out if kind == 'tool_call']
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].id, 'good')

    def test_stray_bracket_does_not_expose_remaining_orphan_tool_fields(self):
        malformed = '{"id":"x","type":"function" , }'
        tail = ' "function":{"name":"skill_view",] "arguments":"{}"}'
        valid = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        out = self.parse([malformed + tail + ' visible answer ' + valid])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' visible answer ')
        calls = [value for kind, value in out if kind == 'tool_call']
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].id, 'good')

    def test_balanced_orphan_value_suppresses_envelope_suffix_fields(self):
        malformed = '{"id":"x","type":"function" , }'
        valid = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        for tail in (
            ' "function":{"name":"skill_view","arguments":"{}"}} "id":"x"',
            ' "function":{"name":"skill_view","arguments":"{}"},"id":"x"',
        ):
            with self.subTest(tail=tail):
                out = self.parse([malformed + tail + ' visible answer ' + valid])
                self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' visible answer ')
                calls = [value for kind, value in out if kind == 'tool_call']
                self.assertEqual(len(calls), 1)
                self.assertEqual(calls[0].id, 'good')

    def test_damaged_object_root_comma_still_allows_following_bare_call(self):
        malformed = '{"id":"x","type":"function" , }'
        orphan = ' "function":{"name":"skill_view","arguments":"{}"}'
        valid = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        out = self.parse([malformed + orphan + '} , ' + valid])
        calls = [value for kind, value in out if kind == 'tool_call']
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].id, 'good')

    def test_unmatched_brace_interrupted_orphan_array_suppresses_following_entry(self):
        malformed = '{"id":"x","type":"function" , }'
        bad = '{"id":"bad","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        good = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        out = self.parse([malformed + ' "function":[{}}, ' + bad + '] visible answer ' + good])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' visible answer ')
        calls = [value for kind, value in out if kind == 'tool_call']
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].id, 'good')

    def test_unresolved_malformed_object_keeps_orphan_object_and_array_tails_closed(self):
        malformed = '{"type":"function","function": function /* unterminated }'
        nested = '{"id":"y","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        for tail in (' "function":[' + nested + '] answer', ' "function":' + nested + ' answer'):
            for parts in ((malformed + tail,), (malformed, tail)):
                with self.subTest(tail=tail, parts=len(parts)):
                    out = self.parse(parts)
                    self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' answer')
                    self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_interrupted_array_close_retires_continuation_and_preserves_reply(self):
        malformed = '{"id":"x","type":"function" , }'
        good = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        out = self.parse([malformed + ' "function":[{}}, ] , visible answer ' + good])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' , visible answer ')
        calls = [value for kind, value in out if kind == 'tool_call']
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].id, 'good')

    def test_labeled_commented_code_example_keeps_nested_tool_shape_inert(self):
        malformed = '{"id":"x","type":"function" , }'
        orphan = ' "function":{"name":"skill_view","arguments":"{}"}'
        bad = '{"id":"bad","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        good = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        for value in (
            '{ /* comment */ "x": ' + bad + ' }',
            '{ // comment\n "x": ' + bad + ' }',
            '{ /* } */ "x": ' + bad + ' }',
        ):
            with self.subTest(value=value):
                out = self.parse([malformed + orphan + ', "Result": ' + value + ' visible answer ' + good])
                self.assertEqual(''.join(item for kind, item in out if kind == 'text'), ', "Result": ' + value + ' visible answer ')
                calls = [item for kind, item in out if kind == 'tool_call']
                self.assertEqual(len(calls), 1)
                self.assertEqual(calls[0].id, 'good')

    def test_comment_carrying_orphan_function_tail_stays_closed(self):
        malformed = '{"type":"function","function": function /* unterminated }'
        nested = '{"id":"y","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        for tail in (
            ' /*x*/"function":[' + nested + '] answer',
            ' //x\n"function":[' + nested + '] answer',
            ' /*x*/"function"/*x*/:/*x*/[' + nested + '] answer',
        ):
            for parts in ((malformed + tail,), (malformed, tail)):
                with self.subTest(tail=tail, parts=len(parts)):
                    parser = self.worker_module.ACPStreamParser(self.extract)
                    out = []
                    for part in parts:
                        out.extend(parser.feed(part))
                    out.extend(parser.flush())
                    self.assertEqual(''.join(item for kind, item in out if kind == 'text'), ' answer')
                    self.assertFalse([item for kind, item in out if kind == 'tool_call'])

    def test_slash_led_labeled_brace_prose_does_not_hide_later_valid_call(self):
        malformed = '{"id":"x","type":"function" , }'
        orphan = ' "function":{"name":"skill_view","arguments":"{}"}'
        good = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        for value in ('{/usr/bin visible answer ', '{ /usr/bin visible answer '):
            with self.subTest(value=value):
                out = self.parse([malformed + orphan + ', "Result": ' + value + good])
                self.assertEqual(''.join(item for kind, item in out if kind == 'text'), ', "Result": ' + value)
                calls = [item for kind, item in out if kind == 'tool_call']
                self.assertEqual(len(calls), 1)
                self.assertEqual(calls[0].id, 'good')

    def test_unquoted_url_inside_labeled_example_does_not_hide_later_valid_call(self):
        malformed = '{"id":"x","type":"function" , }'
        orphan = ' "function":{"name":"skill_view","arguments":"{}"}'
        good = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        for value in (
            '{"x": http://example.com/a} visible answer ',
            '{"x":// { comment\n} visible answer ',
            '{"x":// { comment\n "y":1 } visible answer ',
        ):
            with self.subTest(value=value):
                out = self.parse([malformed + orphan + ', "Result": ' + value + good])
                self.assertEqual(''.join(item for kind, item in out if kind == 'text'), ', "Result": ' + value)
                calls = [item for kind, item in out if kind == 'tool_call']
                self.assertEqual(len(calls), 1)
                self.assertEqual(calls[0].id, 'good')

    def test_inner_interrupted_array_close_does_not_expose_outer_entries(self):
        malformed = '{"id":"x","type":"function" , }'
        bad = '{"id":"bad","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        good = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        out = self.parse([malformed + ' "function":[{}}, [{}}, ] , ' + bad + '] visible answer ' + good])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' visible answer ')
        calls = [value for kind, value in out if kind == 'tool_call']
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].id, 'good')

    def test_non_json_labeled_brace_prose_does_not_hide_later_valid_call(self):
        malformed = '{"id":"x","type":"function" , }'
        orphan = ' "function":{"name":"skill_view","arguments":"{}"}'
        good = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        out = self.parse([malformed + orphan + ', "Result": {not json visible answer ' + good])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ', "Result": {not json visible answer ')
        calls = [value for kind, value in out if kind == 'tool_call']
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].id, 'good')

    def test_labeled_json_examples_after_orphan_are_public_but_inert(self):
        malformed = '{"id":"x","type":"function" , }'
        orphan = ' "function":{"name":"skill_view","arguments":"{}"}'
        bad = '{"id":"bad","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        good = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        unbalanced_string_bad = bad.replace('"{}"', '"{unclosed"')
        for value in ('[' + bad + ']', bad, unbalanced_string_bad):
            with self.subTest(value=value):
                out = self.parse([malformed + orphan + ', "Result": ' + value + ' visible answer ' + good])
                self.assertEqual(''.join(item for kind, item in out if kind == 'text'), ', "Result": ' + value + ' visible answer ')
                calls = [item for kind, item in out if kind == 'tool_call']
                self.assertEqual(len(calls), 1)
                self.assertEqual(calls[0].id, 'good')

    def test_unconfirmed_comma_quoted_reply_is_released_at_stream_end(self):
        malformed = '{"id":"x","type":"function" , }'
        orphan = ' "function":{"name":"skill_view","arguments":"{}"}'
        out = self.parse([malformed + orphan + ', "quoted reply"'])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ', "quoted reply"')

    def test_ordinary_quoted_label_after_orphan_comma_remains_public(self):
        malformed = '{"id":"x","type":"function" , }'
        orphan = ' "function":{"name":"skill_view","arguments":"{}"}'
        out = self.parse([malformed + orphan + ', "Result": visible answer'])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ', "Result": visible answer')

    def test_exact_orphan_envelope_keys_after_comma_remain_suppressed(self):
        malformed = '{"id":"x","type":"function" , }'
        orphan = ' "function":{"name":"skill_view","arguments":"{}"}'
        valid = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        for key in ('id', 'type', 'function', 'name', 'arguments'):
            with self.subTest(key=key):
                out = self.parse([malformed + orphan + ',"' + key + '":"x" visible answer ' + valid])
                self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' visible answer ')
                calls = [value for kind, value in out if kind == 'tool_call']
                self.assertEqual(len(calls), 1)
                self.assertEqual(calls[0].id, 'good')

    def test_direct_orphan_envelope_key_without_comma_remains_suppressed(self):
        malformed = '{"id":"x","type":"function" , }'
        orphan = ' "function":{"name":"skill_view","arguments":"{}"}'
        valid = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        out = self.parse([malformed + orphan + ' "id":"x" visible answer ' + valid])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' visible answer ')
        calls = [value for kind, value in out if kind == 'tool_call']
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].id, 'good')

    def test_scalar_orphan_envelope_value_does_not_drop_following_protocol_key(self):
        malformed = '{"id":"x","type":"function" , }'
        orphan = ' "function":{"name":"skill_view","arguments":"{}"}'
        valid = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        out = self.parse([malformed + orphan + ',"id":123,"type":"function" visible answer ' + valid])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' visible answer ')
        calls = [value for kind, value in out if kind == 'tool_call']
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].id, 'good')

    def test_incomplete_orphan_tail_probe_is_released_at_stream_end(self):
        malformed = '{"id":"x","type":"function" , }'
        out = self.parse([malformed + ', "fun'])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ', "fun')

    def test_unicode_escaped_orphan_function_key_stays_closed_and_chunk_invariant(self):
        malformed = '{"id":"x","type":"function" , }'
        slash = chr(92)
        spellings = [
            slash + 'u0066unction',
            'f' + slash + 'u0075nction',
            'functio' + slash + 'u006E',
            slash + 'u0066' + slash + 'u0075' + slash + 'u006e' + slash + 'u0063' + slash + 'u0074' + slash + 'u0069' + slash + 'u006f' + slash + 'u006e',
        ]
        nested = '{"id":"bad","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        good = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'

        def shape(out):
            return (
                ''.join(value for kind, value in out if kind == 'text'),
                [value.id for kind, value in out if kind == 'tool_call'],
            )

        expected = (' visible answer ', ['good'])
        samples = [malformed + ' "' + escaped + '":[' + nested + '] visible answer ' + good for escaped in spellings]
        for sample in samples:
            with self.subTest(sample=sample):
                self.assertEqual(shape(self.parse([sample])), expected)
            for width in (1, 2, 3, 5, 7, 11, 64):
                pieces = [sample[index:index + width] for index in range(0, len(sample), width)]
                with self.subTest(sample=sample, width=width):
                    self.assertEqual(shape(self.parse(pieces)), expected)
        for sample in (samples[0], samples[-1]):
            for cut in range(1, len(sample)):
                with self.subTest(sample=sample, cut=cut):
                    self.assertEqual(shape(self.parse([sample[:cut], sample[cut:]])), expected)

    def test_tail_probe_whitespace_run_is_not_quadratic_even_when_split(self):
        malformed = '{"id":"x","type":"function" , }'
        pieces = [' ' * 50 for _ in range(1000)]
        started = time.perf_counter()
        out = self.parse([malformed] + pieces + ['ordinary'])
        elapsed = time.perf_counter() - started
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' ' * 1000 * 50 + 'ordinary')
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])
        self.assertLess(elapsed, 2.0)

    def test_tail_probe_output_is_chunk_boundary_invariant(self):
        malformed = '{"id":"x","type":"function" , }'
        unresolved_malformed = '{"type":"function","function": function /* unterminated }'
        unresolved_nested = '{"id":"y","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        bad_call = '{"id":"bad","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        good_call = '{"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        samples = [
            malformed + ' "function":[{}}, [{}}, ] , ' + bad_call + '] visible answer ' + good_call,
            malformed + ' "function":{"name":"skill_view","arguments":"{}"}, "Result": { /* } */ "x": ' + bad_call + ' } visible answer ' + good_call,
            unresolved_malformed + ' "function":[' + unresolved_nested + '] answer',
            unresolved_malformed + ' "function":' + unresolved_nested + ' answer',
            unresolved_malformed + ' /*x*/"function":[' + unresolved_nested + '] answer',
            unresolved_malformed + ' //x\n"function":[' + unresolved_nested + '] answer',
            unresolved_malformed + ' /*x*/"function"/*x*/:/*x*/[' + unresolved_nested + '] answer',
            malformed + ' "function":{"name":"skill_view","arguments":"{}"}, "Result": {/usr/bin visible answer ' + good_call,
            malformed + ' "function":{"name":"skill_view","arguments":"{}"}, "Result": {"x": http://example.com/a} visible answer ' + good_call,
            malformed + ' "function":{"name":"skill_view","arguments":"{}"}, "Result": {"x":// { comment\n} visible answer ' + good_call,
            malformed + ' "function" means ordinary prose',
            malformed + ' "function": ordinary prose',
            malformed + ' "function":{"name":"skill_view","arguments":"{}"} answer',
            malformed + ' "function":[{"id":"y","type":"function","function":{"name":"skill_view","arguments":"{}"}}] answer',
            malformed + ' {"id":"y","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":{"name":"skill_view","arguments":["{}"} visible answer {"id":"y","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":{"name":"skill_view","arguments":[{}}, {"id":"bad","type":"function","function":{"name":"skill_view","arguments":"{}"}}] visible answer {"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":{"name":"skill_view","arguments":"{}"] visible answer {"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":{"name":"skill_view","arguments":"{}"}, {"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":{"name":"skill_view","arguments":["{}"} "quoted reply" {"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":{"name":"skill_view",] "arguments":"{}"} visible answer {"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":{"name":"skill_view","arguments":"{}"}} "id":"x" visible answer {"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":{"name":"skill_view","arguments":"{}"},"id":"x" visible answer {"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":{"name":"skill_view","arguments":"{}"}} , {"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":{"name":"skill_view","arguments":"{}"}, "quoted reply"',
            malformed + ' "function":{"name":"skill_view","arguments":"{}"}, "Result": visible answer',
            malformed + ' "function":{"name":"skill_view","arguments":"{}"} "id":"x" visible answer {"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":{"name":"skill_view","arguments":"{}"},"id":123,"type":"function" visible answer {"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":[{}}, {"id":"bad","type":"function","function":{"name":"skill_view","arguments":"{}"}}] visible answer {"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":{"name":"skill_view","arguments":"{}"}, "Result": [{"id":"bad","type":"function","function":{"name":"skill_view","arguments":"{}"}}] visible answer {"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":{"name":"skill_view","arguments":"{}"}, "Result": {"id":"bad","type":"function","function":{"name":"skill_view","arguments":"{}"}} visible answer {"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":[{}}, ] , visible answer {"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ' "function":{"name":"skill_view","arguments":"{}"}, "Result": {not json visible answer {"id":"good","type":"function","function":{"name":"skill_view","arguments":"{}"}}',
            malformed + ', "fun',
        ]
        def shape(out):
            return (
                ''.join(value for kind, value in out if kind == 'text'),
                len([value for kind, value in out if kind == 'tool_call']),
            )
        for sample in samples:
            expected = shape(self.parse([sample]))
            for cut in range(1, len(sample)):
                with self.subTest(sample=sample, cut=cut):
                    self.assertEqual(shape(self.parse([sample[:cut], sample[cut:]])), expected)

    def test_malformed_bare_protocol_bare_function_keyword_value_is_withheld(self):
        for malformed in (
            '{"id":"x","type":"function","function": function}',
            '{"id":"x","type":"function","function": function,}',
        ):
            with self.subTest(malformed=malformed):
                out = self.parse([malformed + ' answer'])
                self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' answer')
                self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_type_marker_after_closed_id_example_does_not_hide_the_example(self):
        call = '{"id":"x","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        example = '{"id" "x"} '
        out = self.parse([example + call])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), example)
        self.assertEqual(len([value for kind, value in out if kind == 'tool_call']), 1)

    def test_nested_type_marker_inside_id_example_does_not_hide_the_example(self):
        example = '{"id" "x","nested":{"type":"function","function":{"name":"skill_view"}}}'
        out = self.parse([example])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), example)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_malformed_bare_protocol_missing_colon_after_function_key_is_withheld(self):
        malformed = '{"id":"x","type":"function","function" {"name":"skill_view","arguments":"{}"}}'
        out = self.parse([malformed + ' answer'])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' answer')
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_malformed_bare_protocol_missing_function_value_is_withheld(self):
        for malformed in (
            '{"id":"x","type":"function","function"}',
            '{"id":"x","type":"function","function":}',
        ):
            with self.subTest(malformed=malformed):
                out = self.parse([malformed + ' answer'])
                self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' answer')
                self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_malformed_bare_protocol_split_before_function_key_never_leaks(self):
        malformed = '{"id" "x","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        parser = self.worker_module.ACPStreamParser(self.extract)
        out = []
        for index in range(0, len(malformed), 4):
            out.extend(parser.feed(malformed[index:index + 4]))
        out.extend(parser.feed('plain answer'))
        out.extend(parser.flush())
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'plain answer')
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_malformed_bare_protocol_never_leaks_across_chunks(self):
        malformed = '{"id":"x","type":"function","function":{"name":"skill_view","arguments":"{}"},}'
        parser = self.worker_module.ACPStreamParser(self.extract)
        out = []
        for index in range(0, len(malformed), 5):
            out.extend(parser.feed(malformed[index:index + 5]))
        out.extend(parser.feed('plain answer'))
        out.extend(parser.flush())
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'plain answer')
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_bare_tool_call_after_malformed_quoted_example_in_same_chunk_still_runs(self):
        call = '{"id":"x","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        malformed = 'example {"foo",} '
        out = self.parse([malformed + call])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), malformed)
        self.assertEqual(len([value for kind, value in out if kind == 'tool_call']), 1)

    def test_python_set_starting_with_protocol_words_remains_public(self):
        raw = 'use {"id", "type"} literally'
        pieces = [raw[index:index + 4] for index in range(0, len(raw), 4)]
        out = self.parse(pieces)
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), raw)
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_early_invalid_nested_example_remains_public_and_later_call_runs_across_chunks(self):
        nested = json.dumps({"id": "nested", "type": "function", "function": {"name": "skill_view", "arguments": "{}"}})
        call = '{"id":"x","type":"function","function":{"name":"skill_view","arguments":"{}"}}'
        malformed = 'example {"outer" 1,' + nested + '} '
        raw = malformed + call
        pieces = [raw[index:index + 5] for index in range(0, len(raw), 5)]
        out = self.parse(pieces)
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), malformed)
        self.assertEqual(len([value for kind, value in out if kind == 'tool_call']), 1)

    def test_malformed_closed_tool_block_is_withheld_without_swallowing_answer(self):
        raw = '<tool_call>{"id":"x","type":"function","function":{"arguments":"{}"}}</tool_call>answer'
        out = self.parse([raw])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), 'answer')
        self.assertFalse([value for kind, value in out if kind == 'tool_call'])

    def test_bare_function_call_without_id_is_withheld_as_protocol(self):
        raw = '{"type":"function","function":{"name":"skill_view","arguments":"{}"}} answer'
        out = self.parse([raw])
        self.assertEqual(''.join(value for kind, value in out if kind == 'text'), ' answer')

    def test_formatted_xml_tool_call_and_function_definition_json(self):
        body = chr(10) + json.dumps({"id":"x","type":"function","function":{"name":"skill_view","arguments":"{}"}}, indent=2) + chr(10)
        out = self.parse(['<tool_call>' + body + '</tool_call>answer'])
        self.assertEqual(len([v for k,v in out if k == 'tool_call']), 1)
        self.assertEqual(''.join(v for k,v in out if k == 'text'), 'answer')
        definition = '{"type":"function","function":{"name":"skill_view","parameters":{"type":"object"}}}'
        public = self.parse([definition])
        self.assertEqual(''.join(v for k,v in public if k == 'text'), definition)

    def test_reasoning_scrubber_preserves_turkish_text_after_hidden_block(self):
        sys.path.insert(0, str(ROOT / 'third-party/hermes-agent/upstream'))
        from agent.think_scrubber import StreamingThinkScrubber
        scrubber = StreamingThinkScrubber()
        visible = self.worker_module.scrub_stream_text(scrubber, '<think>İ private</think>İstanbul answer')
        visible += self.worker_module.scrub_stream_text(scrubber, '', flush=True)
        self.assertEqual(visible, 'İstanbul answer')

    def test_scoped_prepare_handoff_terminal_gate_preserves_failure_custody(self):
        allowed = self.worker_module.scoped_prepare_handoff_terminal
        for reason in ('text_response(finish_reason=stop)', 'max_iterations_reached(2/2)'):
            self.assertTrue(allowed({'turn_exit_reason': reason, 'failed': False, 'interrupted': False, 'partial': False}), reason)
        self.assertTrue(allowed({'turn_exit_reason': 'pending_tool_result', 'failed': True, 'interrupted': False, 'partial': False}))
        self.assertFalse(allowed({'turn_exit_reason': 'session_persistence_failed', 'failed': True}))
        self.assertFalse(allowed({'turn_exit_reason': 'text_response(finish_reason=stop)', 'failed': True}))
        self.assertFalse(allowed({'turn_exit_reason': 'pending_tool_result', 'failed': True, 'interrupted': True}))
        self.assertFalse(allowed({'turn_exit_reason': 'pending_tool_result', 'failed': True, 'partial': True}))
        self.assertFalse(allowed({'turn_exit_reason': 'max_iterations_reached(2/2)', 'partial': True}))
        self.assertFalse(allowed({'turn_exit_reason': 'local_processing_error(disk)', 'failed': True}))
        self.assertFalse(allowed({'turn_exit_reason': 'interrupted_by_user', 'interrupted': True}))

    def test_pending_tool_result_production_shape_canonicalizes_prepared_replacement(self):
        handoff = self.worker_module.SCOPED_WRITE_HANDOFF
        prepared = {'role': 'tool', 'tool_name': 'file_replace_prepare', 'content': json.dumps({'id': 'operation-one', 'kind': 'file.replace', 'status': 'prepared'})}
        assistant = {'role': 'assistant', 'content': 'unexpected scoped final'}
        result = {'messages': [assistant, prepared], 'turn_exit_reason': 'pending_tool_result', 'failed': True,
                  'interrupted': False, 'partial': False, 'completed': False, 'final_response': '',
                  'error': 'No reply: the turn stopped while a tool result was still pending. Send `continue` to let the model summarize.',
                  'failure_reason': 'loop_error', 'failure_retryable': True}
        self.assertTrue(self.worker_module.canonicalize_scoped_prepared_result(result))
        self.assertEqual(result['final_response'], handoff)
        self.assertEqual(assistant['content'], handoff)
        self.assertEqual(result['turn_exit_reason'], 'prepared_operation_handoff')
        self.assertTrue(result['completed'])
        self.assertFalse(result['failed'])
        self.assertNotIn('error', result)
        self.assertNotIn('failure_reason', result)
        self.assertNotIn('failure_retryable', result)
        upstream_silent_stop = 'No reply: the turn stopped while a tool result was still pending. Send `continue` to let the model summarize.'
        persistence_failure = {'messages': [dict(assistant), dict(prepared)], 'turn_exit_reason': 'pending_tool_result', 'failed': True,
                               'interrupted': False, 'partial': False, 'completed': False, 'final_response': upstream_silent_stop,
                               'error': upstream_silent_stop, 'failure_reason': 'loop_error', 'failure_retryable': True}
        self.assertFalse(self.worker_module.canonicalize_scoped_prepared_result(persistence_failure, incremental_persistence_failed=True))
        self.assertEqual(persistence_failure['final_response'], upstream_silent_stop)
        self.assertTrue(persistence_failure['failed'])
        self.assertEqual(persistence_failure['error'], upstream_silent_stop)
        self.assertEqual(persistence_failure['failure_reason'], 'loop_error')
        self.assertTrue(persistence_failure['failure_retryable'])
        self.assertNotEqual(persistence_failure['turn_exit_reason'], 'prepared_operation_handoff')
        self.assertFalse(self.worker_module.canonicalize_scoped_prepared_result({'messages': [dict(assistant), dict(prepared)], 'turn_exit_reason': 'session_persistence_failed', 'failed': True}))

        patch_prepared = {'role': 'tool', 'tool_name': 'file_patch_prepare', 'content': json.dumps({'id': 'operation-patch', 'kind': 'file.replace', 'status': 'prepared'})}
        patch_result = {'messages': [dict(assistant), patch_prepared], 'turn_exit_reason': 'pending_tool_result', 'failed': True,
                        'interrupted': False, 'partial': False, 'completed': False, 'final_response': ''}
        self.assertTrue(self.worker_module.canonicalize_scoped_prepared_result(patch_result))
        self.assertEqual(patch_result['final_response'], handoff)

        completion = 'The approved replacement is written.'
        receipt_continuation = {'messages': [
            {'role': 'user', 'content': 'repair the file'}, dict(assistant), dict(prepared),
            {'role': 'user', 'content': 'Executor receipt: operation operation-one (file.replace) is succeeded.'},
            {'role': 'assistant', 'content': completion},
        ], 'turn_exit_reason': 'text_response(finish_reason=stop)', 'failed': False,
            'interrupted': False, 'partial': False, 'completed': True, 'final_response': completion}
        self.assertFalse(self.worker_module.canonicalize_scoped_prepared_result(receipt_continuation))
        self.assertEqual(receipt_continuation['final_response'], completion)


    def test_pending_tool_result_canonicalizes_prepared_repository_test(self):
        handoff = self.worker_module.PROJECT_TEST_HANDOFF
        prepared = {'role': 'tool', 'tool_name': 'repository_test_prepare', 'content': json.dumps({'id': 'operation-test', 'kind': 'repository.test', 'status': 'prepared'})}
        assistant = {'role': 'assistant', 'content': 'test is ready'}
        result = {'messages': [assistant, prepared], 'turn_exit_reason': 'pending_tool_result', 'failed': True,
                  'interrupted': False, 'partial': False, 'completed': False, 'final_response': ''}
        self.assertTrue(self.worker_module.canonicalize_scoped_prepared_result(result))
        self.assertEqual(result['final_response'], handoff)
        self.assertEqual(assistant['content'], handoff)
        mixed = {'messages': [dict(assistant), dict(prepared), {'role': 'tool', 'tool_name': 'file_replace_prepare', 'content': json.dumps({'id': 'operation-write', 'kind': 'file.replace', 'status': 'prepared'})}],
                 'turn_exit_reason': 'pending_tool_result', 'failed': True, 'interrupted': False, 'partial': False, 'completed': False, 'final_response': ''}
        self.assertFalse(self.worker_module.canonicalize_scoped_prepared_result(mixed))

        completion = 'The repository test passed; the repair is complete.'
        receipt_continuation = {'messages': [
            {'role': 'user', 'content': 'repair the project'}, dict(assistant), dict(prepared),
            {'role': 'user', 'content': 'Executor receipt: operation operation-test (repository.test) is succeeded.'},
            {'role': 'assistant', 'content': completion},
        ], 'turn_exit_reason': 'text_response(finish_reason=stop)', 'failed': False,
            'interrupted': False, 'partial': False, 'completed': True, 'final_response': completion}
        self.assertFalse(self.worker_module.canonicalize_scoped_prepared_result(receipt_continuation))
        self.assertEqual(receipt_continuation['final_response'], completion)


    def test_project_stale_read_elision_only_replaces_reads_superseded_by_write_receipts(self):
        large_text = 'original file contents\n' * 30
        read = lambda path, text=large_text: {'role': 'tool', 'tool_name': 'repository_read', 'content': json.dumps({'value': {'text': text, 'path': path}})}
        receipt = {'role': 'user', 'content': 'Executor receipt: operation operation-one (file.replace) is succeeded.  Replacement path: "src/changed.mjs". Prepared change summary (untrusted model-authored text): "x".'}
        messages = [
            {'role': 'user', 'content': 'repair the project'},
            read('src/changed.mjs'),
            read('src/unmodified.mjs'),
            receipt,
            read('src/changed.mjs', 'current file contents\n' * 30),
        ]
        del messages[1]['tool_name']
        rendered = self.worker_module.project_stale_read_elided_messages(messages)
        first = json.loads(rendered[1]['content'])
        self.assertIn('stale pre-write repository_read elided', first['value']['text'])
        self.assertTrue(first['value']['stalePreWriteReadElided'])
        self.assertEqual(first['value']['path'], 'src/changed.mjs')
        self.assertIn('original file contents', json.loads(rendered[2]['content'])['value']['text'])
        self.assertIn('current file contents', json.loads(rendered[4]['content'])['value']['text'])
        unreceipted = messages[:3]
        self.assertIs(self.worker_module.project_stale_read_elided_messages(unreceipted), unreceipted)
        failed = [messages[0], messages[1], {'role': 'user', 'content': 'Executor receipt: operation operation-one (file.replace) is failed.  Replacement path: "src/changed.mjs".'}]
        self.assertIs(self.worker_module.project_stale_read_elided_messages(failed), failed)

    def test_project_state_tool_call_arguments_are_rendered_for_write_continuity(self):
        write_arguments = {'resourceId': 'resource', 'baseSha256': 'a' * 64, 'path': 'src/changed.mjs', 'content': 'export const current = true;\n', 'changeSummary': 'update current state'}
        patch_arguments = {'path': 'src/index.mjs', 'edits': [{'find': 'old', 'replace': 'new'}], 'changeSummary': 'patch entrypoint'}
        assistant = {'role': 'assistant', 'content': 'writes prepared', 'tool_calls': [
            {'id': 'write', 'type': 'function', 'function': {'name': 'file_replace_prepare', 'arguments': json.dumps(write_arguments)}},
            {'id': 'patch', 'type': 'function', 'function': {'name': 'file_patch_prepare', 'arguments': patch_arguments}},
            {'id': 'read', 'type': 'function', 'function': {'name': 'repository_read', 'arguments': {'path': 'src/changed.mjs'}}},
        ]}
        test_call = {'role': 'assistant', 'content': None, 'tool_calls': [{'id': 'test', 'type': 'function', 'function': {'name': 'repository_test_prepare', 'arguments': json.dumps({'resourceId': 'resource', 'testFile': 'tests/repair.test.mjs'})}}]}
        messages = [{'role': 'user', 'content': 'repair'}, assistant, test_call]
        rendered = self.worker_module.project_state_tool_call_rendered_messages(messages)
        self.assertIsNot(rendered[1], assistant)
        self.assertEqual(assistant['content'], 'writes prepared')
        self.assertIn('writes prepared', rendered[1]['content'])
        self.assertIn('Prepared state-changing tool-call arguments for continuity', rendered[1]['content'])
        self.assertIn('file_replace_prepare: {"path":"src/changed.mjs"', rendered[1]['content'])
        self.assertIn('export const current = true;\\n', rendered[1]['content'])
        self.assertIn('file_patch_prepare: {"path":"src/index.mjs"', rendered[1]['content'])
        self.assertNotIn('resourceId', rendered[1]['content'])
        self.assertNotIn('baseSha256', rendered[1]['content'])
        self.assertNotIn('repository_read:', rendered[1]['content'])
        self.assertIn('repository_test_prepare: {"testFile":"tests/repair.test.mjs"}', rendered[2]['content'])
        self.assertIs(self.worker_module.project_state_tool_call_rendered_messages([messages[0]])[0], messages[0])

    def test_terminal_write_receipts_compact_large_confirmed_write_payloads(self):
        large_content = 'export const current = "' + ('x' * 400) + '";\n'
        write_arguments = {'path': 'src/changed.mjs', 'content': large_content, 'changeSummary': 'replace current state'}
        patch_arguments = {'path': 'src/index.mjs', 'edits': [{'find': 'old', 'replace': 'new'}], 'changeSummary': 'patch entrypoint'}
        assistant = {'role': 'assistant', 'content': 'writes prepared', 'tool_calls': [
            {'id': 'write', 'type': 'function', 'function': {'name': 'file_replace_prepare', 'arguments': json.dumps(write_arguments)}},
            {'id': 'patch', 'type': 'function', 'function': {'name': 'file_patch_prepare', 'arguments': patch_arguments}},
        ]}
        prepared = {'role': 'tool', 'tool_call_id': 'write', 'content': json.dumps({'id': 'operation-write', 'kind': 'file.replace', 'status': 'prepared'})}
        receipt = {'role': 'user', 'content': 'Executor receipt: operation operation-write (file.replace) is succeeded.  Replacement path: "src/changed.mjs". Prepared change summary (untrusted model-authored text): "replace current state".'}
        messages = [{'role': 'user', 'content': 'repair'}, assistant, prepared, receipt]
        immediate = self.worker_module.project_state_tool_call_rendered_messages(messages)
        self.assertIn('x' * 100, immediate[1]['content'])
        self.assertNotIn('"terminalReceiptContentElided":true', immediate[1]['content'])
        later_messages = messages + [{'role': 'assistant', 'content': 'continuing'}]
        rendered = self.worker_module.project_state_tool_call_rendered_messages(later_messages)
        self.assertNotIn('x' * 100, rendered[1]['content'])
        self.assertIn('file_replace_prepare: {"path":"src/changed.mjs"', rendered[1]['content'])
        self.assertIn('"terminalReceiptContentElided":true', rendered[1]['content'])
        self.assertIn('"changeSummary":"replace current state"', rendered[1]['content'])
        self.assertIn('"edits":[{"find":"old","replace":"new"}]', rendered[1]['content'])
        unreceipted = self.worker_module.project_state_tool_call_rendered_messages(messages[:3])
        self.assertIn('x' * 100, unreceipted[1]['content'])
        for status in ('failed', 'cancelled', 'unknown'):
            unsuccessful_receipt = {'role': 'user', 'content': receipt['content'].replace(' is succeeded.', ' is ' + status + '.')}
            unsuccessful = self.worker_module.project_state_tool_call_rendered_messages(messages[:3] + [unsuccessful_receipt, {'role': 'assistant', 'content': 'continuing'}])
            self.assertIn('x' * 100, unsuccessful[1]['content'], status)
            self.assertNotIn('"terminalReceiptContentElided":true', unsuccessful[1]['content'], status)

    def test_false_prepared_handoff_correction_requires_preparation_after_latest_user(self):
        user = {'role': 'user', 'content': 'repair the project'}
        prepared_write = {'role': 'tool', 'tool_name': 'file_replace_prepare', 'content': json.dumps({'id': 'operation-write', 'kind': 'file.replace', 'status': 'prepared'})}
        prepared_test = {'role': 'tool', 'tool_name': 'repository_test_prepare', 'content': json.dumps({'id': 'operation-test', 'kind': 'repository.test', 'status': 'prepared'})}
        false_write = {'messages': [user], 'final_response': self.worker_module.SCOPED_WRITE_HANDOFF, 'failed': False, 'interrupted': False, 'partial': False}
        self.assertEqual(self.worker_module.false_prepared_handoff_correction(false_write), self.worker_module.FALSE_PREPARED_WRITE_CORRECTION)
        actual_write = {'messages': [user, prepared_write], 'final_response': self.worker_module.SCOPED_WRITE_HANDOFF, 'failed': False, 'interrupted': False, 'partial': False}
        self.assertIsNone(self.worker_module.false_prepared_handoff_correction(actual_write))
        stale_write = {'messages': [prepared_write, user], 'final_response': self.worker_module.SCOPED_WRITE_HANDOFF, 'failed': False, 'interrupted': False, 'partial': False}
        self.assertEqual(self.worker_module.false_prepared_handoff_correction(stale_write), self.worker_module.FALSE_PREPARED_WRITE_CORRECTION)
        false_test = {'messages': [user], 'final_response': self.worker_module.PROJECT_TEST_HANDOFF, 'failed': False, 'interrupted': False, 'partial': False}
        self.assertEqual(self.worker_module.false_prepared_handoff_correction(false_test), self.worker_module.FALSE_PREPARED_TEST_CORRECTION)
        actual_test = {'messages': [user, prepared_test], 'final_response': self.worker_module.PROJECT_TEST_HANDOFF, 'failed': False, 'interrupted': False, 'partial': False}
        self.assertIsNone(self.worker_module.false_prepared_handoff_correction(actual_test))
        self.assertIsNone(self.worker_module.false_prepared_handoff_correction({'messages': [user], 'final_response': 'ordinary final', 'failed': False}))

    def test_host_tools_create_a_resolvable_harness_toolset(self):
        from tools.registry import registry
        from toolsets import resolve_toolset
        worker = self.worker_module.Worker()
        worker.registry = registry
        try:
            worker.register_host_tools([{'name': 'repository_read', 'description': 'fixture read', 'parameters': {'type': 'object', 'properties': {}}}])
            self.assertIn('repository_read', resolve_toolset('harness'))
            worker.register_host_tools([])
            self.assertNotIn('repository_read', resolve_toolset('harness'))
        finally:
            for name in list(worker.host_names):
                registry.deregister(name)
            worker.host_names.clear()


class ContextCaptureFixture(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("context_capture_fixture", ROOT / "packages/runtime-hermes/context_capture.py")
        self.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.module)
        self.capture = self.module.NativeContextCapture()

    def test_append_reports_only_new_tool_metadata_and_exact_unicode_bytes(self):
        messages = [{"role": "system", "content": "Stable policy"}, {"role": "user", "content": "Private 日本語"}]
        first = self.capture.capture(messages, "a" * 64, [])
        expected = sum(len(json.dumps(message, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")) for message in messages)
        self.assertEqual(first["sourceBytes"], expected)
        tool = {"role": "tool", "tool_call_id": "call-one", "content": "Private result 日本語"}
        messages.append(tool)
        next_cut = self.capture.capture(messages, "a" * 64, [])
        self.assertEqual(next_cut["reusedSources"], 2)
        self.assertEqual(len(next_cut["sources"]), 1)
        self.assertEqual(next_cut["inspectedSources"], 3)
        self.assertEqual(next_cut["newToolResults"], 1)
        self.assertEqual(next_cut["newToolResultBytes"], len(json.dumps(tool, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")))
        self.assertNotIn("Private", json.dumps(next_cut))
        unchanged = self.capture.capture(messages, "a" * 64, [])
        self.assertEqual(unchanged["change"], "UNCHANGED")
        self.assertEqual(unchanged["sources"], [])

    def test_in_place_native_mutation_rebuilds_instead_of_reusing_object_identity(self):
        messages = [{"role": "user", "content": "Before"}]
        first = self.capture.capture(messages, "a" * 64, [])
        messages[0]["content"] = "After"
        next_cut = self.capture.capture(messages, "a" * 64, [])
        self.assertEqual(next_cut["change"], "RESET")
        self.assertEqual(next_cut["reusedSources"], 0)
        self.assertGreater(next_cut["generation"], first["generation"])
        self.assertNotEqual(next_cut["sources"][0]["sha256"], first["sources"][0]["sha256"])

    def test_rewind_binding_and_native_schema_changes_retire_the_prefix(self):
        messages = [{"role": "user", "content": "One"}, {"role": "assistant", "content": "Two"}]
        prior = self.capture.capture(messages, "a" * 64, [])
        for next_messages, binding, tools in [(messages[:1], "a" * 64, []), (messages[:1], "b" * 64, []), (messages[:1], "b" * 64, [{"name": "new-tool"}])]:
            current = self.capture.capture(next_messages, binding, tools)
            self.assertEqual(current["change"], "RESET")
            self.assertGreater(current["generation"], prior["generation"])
            self.assertIsNone(current["newToolResults"])
            prior = current

    def test_source_limits_and_unsupported_shapes_retire_metadata_without_returning_content(self):
        first = self.capture.capture([{"role": "user", "content": "Before"}], "a" * 64, [])
        self.assertEqual(self.capture.capture([{}] * 4097, "a" * 64, []), {"version": 1, "status": "UNAVAILABLE", "reason": "SOURCE_LIMIT"})
        self.assertEqual(self.capture.capture(["Private source"], "a" * 64, []), {"version": 1, "status": "UNAVAILABLE", "reason": "UNSUPPORTED_SOURCE"})
        next_cut = self.capture.capture([{"role": "user", "content": "Before"}], "a" * 64, [])
        self.assertEqual(next_cut["change"], "RESET")
        self.assertGreater(next_cut["generation"], first["generation"])
        with self.assertRaises(OverflowError):
            self.module.fingerprint({"content": "Native source too large for remaining bytes"}, 8)

    def test_deep_or_cyclic_native_content_is_unavailable_without_escaping_the_observer(self):
        first = self.capture.capture([{"role": "user", "content": "Original"}], "a" * 64, [])
        deep = []
        for _ in range(1100):
            deep = [deep]
        self.assertEqual(self.capture.capture([{"role": "tool", "content": deep}], "a" * 64, []), {"version": 1, "status": "UNAVAILABLE", "reason": "SOURCE_LIMIT"})
        cycle = []
        cycle.append(cycle)
        self.assertEqual(self.capture.capture([{"role": "tool", "content": cycle}], "a" * 64, []), {"version": 1, "status": "UNAVAILABLE", "reason": "UNSUPPORTED_SOURCE"})
        self.assertEqual(self.capture.capture([{"role": "user", "content": "\ud800"}], "a" * 64, []), {"version": 1, "status": "UNAVAILABLE", "reason": "UNSUPPORTED_SOURCE"})
        recovered = self.capture.capture([{"role": "user", "content": "Original"}], "a" * 64, [])
        self.assertEqual(recovered["change"], "RESET")
        self.assertGreater(recovered["generation"], first["generation"])


class AutomaticContainmentFixture(unittest.TestCase):
    def setUp(self):
        def load(name, file):
            spec = importlib.util.spec_from_file_location(name, ROOT / "packages/runtime-hermes" / file)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module
        self.protection = load("automatic_protection_fixture", "compaction_protection.py")
        self.checkpoint = load("automatic_checkpoint_fixture", "memory_checkpoint.py")
        class Compressor:
            def prune_tool_results_only(self, messages, **kwargs):
                return messages[1:], 1
            def _micro_compact(self, messages, **kwargs):
                return messages[1:]
        class Agent:
            def __init__(self):
                self.context_compressor = Compressor()
            def _compress_context(self, messages, system_message, **kwargs):
                return messages[1:], "rewritten system"
        self.agent = Agent()
        self.binding = {"ctx": {"threadId": "thread", "runId": "run", "epoch": 2}, "sessionPath": "/fixture/session.json", "modelId": "fixture-model", "accountId": None}
        self.required = {"apiVersion": 1, "required": True}
        self.capability = {"apiVersion": 1, "strategy": "REFUSE_UNPROTECTED_FOREGROUND"}
        self.receipts = []
        self.messages = [{"role": "user", "content": "unresolved instruction"}, {"role": "tool", "content": "exact retained source"}]

    def scope(self, requirement=None, current=lambda: None):
        return self.protection.contain_automatic(self.agent, self.required if requirement is None else requirement, self.binding, current, self.receipts.append, self.capability)


    def test_extraction_bias_anchor_present_in_pristine_upstream(self):
        # The host-side extraction-bias wrap in packages/runtime-hermes/worker.py
        # inserts its guidance at a fixed anchor sentence in the vendored
        # summary-prompt builder. The vendored-purity contract already fails on
        # any byte drift, but a deliberate upstream pin update could carry new
        # wording past that contract while the wrap silently no-ops (its guard
        # returns the prompt unchanged when the anchor is absent). Pin the
        # anchor relationship so that failure mode is loud at update time.
        upstream = (ROOT / "third-party/hermes-agent/upstream/agent/context_compressor.py").read_text(encoding="utf-8")
        self.assertIn("Produce only the structured summary; do not add a greeting, preamble, or prefix. ", upstream)

    def test_projection_selection_preserves_active_tail_and_structured_results(self):
        active = [
            {"role": "user", "content": "original"},
            {"role": "assistant", "content": "completed prose"},
            {"role": "user", "content": "recent"},
            {"role": "assistant", "content": None, "tool_calls": [{"id": "active-read"}]},
            {"role": "tool", "tool_call_id": "active-read", "content": "exact active evidence"},
        ]
        self.assertEqual(self.protection.selection(active), ([2, 3, 4], [], 1))
        completed = [
            {"role": "user", "content": "original"},
            {"role": "assistant", "content": None, "tool_calls": [{"id": "complete-read"}]},
            {"role": "tool", "tool_call_id": "complete-read", "content": "exact evidence 界"},
            {"role": "assistant", "content": "completed prose"},
            {"role": "user", "content": "recent"},
        ]
        self.assertEqual(self.protection.selection(completed), ([1, 4], [2], 1))
        projection = self.protection._tool_result_projection(completed[2], "native-record:" + "d" * 64 + ":2")
        evidence = json.loads(projection["content"])
        exact = "exact evidence 界"
        self.assertEqual(evidence["originalBytes"], len(exact.encode("utf8")))
        self.assertEqual(evidence["contentDigest"], hashlib.sha256(exact.encode("utf8")).hexdigest())
        self.assertIsNone(evidence["contextHandle"])
        structured = json.loads(json.dumps(completed))
        structured[2]["content"] = {"z": 1, "a": "界"}
        self.assertEqual(self.protection.selection(structured), ([1, 2, 4], [], 1))

    def test_all_native_call_shapes_refuse_without_replacing_or_mutating_the_live_list(self):
        before = json.loads(json.dumps(self.messages))
        with self.scope():
            for trigger in ("turn_start_threshold", "pre_api", "post_tool", "overflow", "idle", "engine_preflight"):
                with self.subTest(trigger=trigger):
                    messages, system = self.agent._compress_context(self.messages, "exact system", trigger=trigger, bypass_cooldown=trigger == "overflow")
                    self.assertIs(messages, self.messages)
                    self.assertEqual(system, "exact system")
            messages, count = self.agent.context_compressor.prune_tool_results_only(self.messages, current_tokens=30000)
            self.assertIs(messages, self.messages)
            self.assertEqual(count, 0)
            self.assertIs(self.agent.context_compressor._micro_compact(self.messages, turn_session_id="session"), self.messages)
        self.assertEqual(self.messages, before)
        self.assertEqual([value["method"] for value in self.receipts], ["compress"] * 6 + ["prune", "micro"])
        for value in self.receipts:
            self.assertEqual(value["status"], "REFUSED")
            self.assertEqual(value["reason"], "AUTOMATIC_PROTECTION_UNAVAILABLE")
            self.assertEqual(value["owner"], self.binding)
            self.assertNotIn("afterBytes", value)

    def test_cancellation_and_exception_restore_every_original_instance_override(self):
        compressor = self.agent.context_compressor
        for target, name in ((self.agent, "_compress_context"), (compressor, "prune_tool_results_only"), (compressor, "_micro_compact")):
            setattr(target, name, getattr(target, name))
        original_agent, original_compressor = vars(self.agent).copy(), vars(compressor).copy()
        cancelled = False
        def current():
            if cancelled:
                raise RuntimeError("cancelled")
        with self.assertRaises(KeyboardInterrupt):
            with self.scope(current=current):
                cancelled = True
                self.assertIs(self.agent._compress_context(self.messages, "system")[0], self.messages)
                raise KeyboardInterrupt()
        self.assertEqual(vars(self.agent), original_agent)
        self.assertEqual(vars(compressor), original_compressor)
        self.assertEqual(self.receipts[0]["reason"], "HOST_REVOKED")
        self.assertEqual(self.agent._compress_context(self.messages, "system"), (self.messages[1:], "rewritten system"))

    def test_flag_off_leaves_native_and_manual_calls_unchanged(self):
        before_agent, before_compressor = vars(self.agent).copy(), vars(self.agent.context_compressor).copy()
        with self.protection.contain_automatic(self.agent, None, None, None, None, None):
            self.assertEqual(self.agent._compress_context(self.messages, "system", force=True), (self.messages[1:], "rewritten system"))
            self.assertEqual(self.agent.context_compressor.prune_tool_results_only(self.messages), (self.messages[1:], 1))
            self.assertEqual(self.agent.context_compressor._micro_compact(self.messages), self.messages[1:])
        self.assertEqual(vars(self.agent), before_agent)
        self.assertEqual(vars(self.agent.context_compressor), before_compressor)
        self.assertEqual(self.receipts, [])

    def test_missing_capability_or_invalid_required_policy_cannot_fall_back(self):
        for policy in ({"apiVersion": True, "required": True}, {"apiVersion": 1, "required": False}, {"apiVersion": 2, "required": True}, {"apiVersion": 1, "required": True, "extra": True}):
            with self.subTest(policy=policy), self.assertRaises(self.protection.ProtectionError):
                self.protection.assert_automatic_requirement(policy, self.capability)
        with self.assertRaises(self.protection.ProtectionError):
            self.protection.assert_automatic_requirement(self.required, None)
        for key, value in (("runId", ""), ("threadId", ""), ("epoch", True)):
            with self.subTest(owner=key), self.assertRaises(self.protection.ProtectionError):
                original = self.binding["ctx"][key]
                try:
                    self.binding["ctx"][key] = value
                    with self.scope():
                        self.fail("Invalid foreground owner reached native work")
                finally:
                    self.binding["ctx"][key] = original
        self.assertEqual(self.receipts, [])

    def test_m05_checkpoint_remains_outermost_and_failure_never_reaches_compaction(self):
        order = []
        def persist(request):
            order.append("checkpoint")
            return {"apiVersion": 2, "requestId": request["requestId"], "checkpointId": "receipt", "digest": "a" * 64, "persisted": True}
        self.receipts = order
        with self.scope(), self.checkpoint.native_memory_checkpoint(self.agent, {"apiVersion": 2, "required": True}, self.binding, persist, lambda: None, {"apiVersion": 2, "hostOwned": True}):
            self.assertIs(self.agent._compress_context(self.messages, "system")[0], self.messages)
        self.assertEqual(order[0], "checkpoint")
        self.assertEqual(order[1]["status"], "REFUSED")
        order.clear()
        def fail(request):
            order.append("checkpoint failed")
            raise RuntimeError("persistence denied")
        with self.scope(), self.checkpoint.native_memory_checkpoint(self.agent, {"apiVersion": 2, "required": True}, self.binding, fail, lambda: None, {"apiVersion": 2, "hostOwned": True}):
            with self.assertRaisesRegex(RuntimeError, "persistence denied"):
                self.agent._compress_context(self.messages, "system")
        self.assertEqual(order, ["checkpoint failed"])
        self.assertNotIn("_compress_context", vars(self.agent))


class WorkerControlPlaneFixture(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("worker_control_plane_fixture", WORKER)
        self.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.module)

    def test_main_routes_cancel_and_dispose_to_a_separate_control_executor(self):
        module = self.module
        created = []
        submissions = []

        class FakeExecutor:
            def __init__(self, max_workers, thread_name_prefix):
                self.max_workers = max_workers
                self.thread_name_prefix = thread_name_prefix
                self.shutdown_called = False
                created.append(self)

            def submit(self, fn, request):
                submissions.append((self, fn, request))

            def shutdown(self, wait=False, cancel_futures=True):
                self.shutdown_called = True

        lines = [
            json.dumps({"id": 1, "method": "hello", "params": {}}) + "\n",
            json.dumps({"id": 2, "method": "skills.list", "params": {}}) + "\n",
            json.dumps({"id": 3, "method": "agent.cancel", "params": {}}) + "\n",
            json.dumps({"id": 4, "method": "agent.dispose", "params": {}}) + "\n",
            json.dumps({"id": 5, "method": "agent.cancelBackground", "params": {}}) + "\n",
        ]
        original_executor = module.ThreadPoolExecutor
        original_stdin = sys.stdin
        original_emit = module.emit
        try:
            module.ThreadPoolExecutor = FakeExecutor
            sys.stdin = iter(lines)
            module.emit = lambda frame: None
            module.main()
        finally:
            module.ThreadPoolExecutor = original_executor
            sys.stdin = original_stdin
            module.emit = original_emit

        self.assertEqual(len(created), 2)
        rpc, control = created
        self.assertEqual((rpc.max_workers, control.max_workers), (4, 2))
        self.assertNotEqual(rpc.thread_name_prefix, control.thread_name_prefix)
        self.assertTrue(rpc.shutdown_called)
        self.assertTrue(control.shutdown_called)
        routed = {request["method"]: executor for executor, _fn, request in submissions}
        self.assertIs(routed["skills.list"], rpc)
        self.assertIs(routed["agent.cancelBackground"], rpc)
        self.assertIs(routed["agent.cancel"], control)
        self.assertIs(routed["agent.dispose"], control)
        self.assertNotIn("hello", routed)

    def test_unanswered_host_call_has_a_finite_sanitized_timeout(self):
        module = self.module
        worker = module.Worker()
        secret = "PRIVATE_HOST_CALL_SECRET"
        original_emit = module.emit
        had_timeout = hasattr(module, "HOST_CALL_TIMEOUT_SECONDS")
        original_timeout = getattr(module, "HOST_CALL_TIMEOUT_SECONDS", None)
        cancel_guard = threading.Timer(1.0, worker.cancelled.set)
        try:
            module.emit = lambda frame: None
            module.HOST_CALL_TIMEOUT_SECONDS = 0.2
            cancel_guard.start()
            with self.assertRaises(RuntimeError) as raised:
                worker.host_call("$transport.usage", {"secret": secret})
        finally:
            cancel_guard.cancel()
            module.emit = original_emit
            if had_timeout:
                module.HOST_CALL_TIMEOUT_SECONDS = original_timeout
            elif hasattr(module, "HOST_CALL_TIMEOUT_SECONDS"):
                del module.HOST_CALL_TIMEOUT_SECONDS
        self.assertEqual(str(raised.exception), "Host call timed out")
        self.assertNotIn(secret, str(raised.exception))


class WorkerFixture(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="hermes-original-")
        env = {k: v for k, v in os.environ.items() if k.upper() in {"SYSTEMROOT", "WINDIR", "PATH", "TEMP", "TMP"}}
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        self.proc = subprocess.Popen([sys.executable, "-I", "-S", "-B", str(WORKER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf8", env=env)
        self.frames = queue.Queue()
        self.stderr = []
        threading.Thread(target=lambda: [self.frames.put(json.loads(line)) for line in self.proc.stdout], daemon=True).start()
        threading.Thread(target=lambda: [self.stderr.append(line) for line in self.proc.stderr], daemon=True).start()
        self.counter = 0
        self.host_calls = []
        self.m04_snapshot = None
        self.compaction_commit = True
        self.on_compaction_commit = None
        self.transport_usage = None
        self.gate_result = None
        self.scoped_prepare_failed = False

    def tearDown(self):
        self.proc.terminate()
        self.proc.wait(timeout=10)
        for stream in (self.proc.stdin, self.proc.stdout, self.proc.stderr):
            stream.close()
        self.tmp.cleanup()

    def request(self, method, params, error_code=None, events=None):
        self.counter += 1
        self.proc.stdin.write(json.dumps({"id": self.counter, "method": method, "params": params}) + "\n")
        self.proc.stdin.flush()
        while True:
            try:
                frame = self.frames.get(timeout=30)
            except queue.Empty:
                self.fail("Worker timed out: " + "".join(self.stderr[-30:]))
            if events is not None:
                events.append(frame)
            if "hostCall" in frame:
                call = frame["hostCall"]
                self.host_calls.append(call["name"])
                result = {"acquired": True} if call["name"] == "$background.acquire" else self.m04_snapshot if call["name"] == "$context.tools.snapshot" else {}
                if call["name"] == "$transport.usage" and self.transport_usage is not None:
                    result = self.transport_usage
                if call["name"] == "host_gate" and self.gate_result is not None:
                    result = self.gate_result
                if call["name"] == "repository_read":
                    result = {"read": "scoped-read-result"}
                if call["name"] == "file_replace_prepare":
                    result = {"id": "scoped-prepare-result", "threadId": "scoped-write", "revision": 1, "kind": "file.replace", "args": {"resourceId": "project", "path": "src/solve.mjs", "content": "fixed", "expectedSha256": "before"}, "resourceIds": ["project"], "preconditions": {"sha256": "before"}, "description": "fixture replacement", "approved": False, "createdAt": "2026-01-01T00:00:00Z"}
                    if self.scoped_prepare_failed:
                        result["status"] = "failed"
                if call["name"] == "repository_test_prepare":
                    result = {"id": "scoped-test-result", "threadId": "scoped-write", "revision": 1, "kind": "repository.test", "status": "prepared", "args": {"resourceId": "project", "testFile": "tests/public.test.mjs", "recipe": "node-test"}, "resourceIds": ["project"], "preconditions": {"testSha256": "before"}, "description": "fixture repository test", "approved": False, "createdAt": "2026-01-01T00:00:00Z"}
                if call["name"] == "$context.compaction.commit":
                    if self.on_compaction_commit is not None:
                        self.on_compaction_commit()
                    result = {"version": 1, "accepted": self.compaction_commit, "planDigest": call["args"]["planDigest"]}
                self.proc.stdin.write(json.dumps({"hostResult": {"id": call["id"], "result": result}}) + "\n")
                self.proc.stdin.flush()
            elif frame.get("id") == self.counter:
                if error_code is not None:
                    self.assertEqual(frame.get("error", {}).get("code"), error_code, frame)
                    return frame["error"]
                self.assertNotIn("error", frame, frame)
                return frame["result"]

    def hello(self, review=False, config=None, managed_review=False):
        return self.request("hello", {"home": self.tmp.name, "managedReview": managed_review, "acpCommand": sys.executable, "acpArgs": ["-I", "-S", "-B", str(Path(__file__).resolve()), "scripted-acp"], "dependencyRoot": str(ROOT / ".harness-hermes-python-deps"), "config": config or {"auxiliary": {"background_review": {"enabled": review}}}})

    def until_settled(self):
        events = []
        while True:
            try:
                frame = self.frames.get(timeout=45)
            except queue.Empty:
                self.fail("No settlement: " + "".join(self.stderr[-30:]))
            if "hostCall" in frame:
                call = frame["hostCall"]
                self.host_calls.append(call["name"])
                result = {"acquired": True} if call["name"] == "$background.acquire" else self.m04_snapshot if call["name"] == "$context.tools.snapshot" else {}
                if call["name"] == "$transport.usage" and self.transport_usage is not None:
                    result = self.transport_usage
                if call["name"] == "host_gate" and self.gate_result is not None:
                    result = self.gate_result
                if call["name"] == "repository_read":
                    result = {"read": "scoped-read-result"}
                if call["name"] == "file_replace_prepare":
                    result = {"id": "scoped-prepare-result", "threadId": "scoped-write", "revision": 1, "kind": "file.replace", "args": {"resourceId": "project", "path": "src/solve.mjs", "content": "fixed", "expectedSha256": "before"}, "resourceIds": ["project"], "preconditions": {"sha256": "before"}, "description": "fixture replacement", "approved": False, "createdAt": "2026-01-01T00:00:00Z"}
                    if self.scoped_prepare_failed:
                        result["status"] = "failed"
                if call["name"] == "repository_test_prepare":
                    result = {"id": "scoped-test-result", "threadId": "scoped-write", "revision": 1, "kind": "repository.test", "status": "prepared", "args": {"resourceId": "project", "testFile": "tests/public.test.mjs", "recipe": "node-test"}, "resourceIds": ["project"], "preconditions": {"testSha256": "before"}, "description": "fixture repository test", "approved": False, "createdAt": "2026-01-01T00:00:00Z"}
                self.proc.stdin.write(json.dumps({"hostResult": {"id": call["id"], "result": result}}) + "\n")
                self.proc.stdin.flush()
            else:
                events.append(frame)
            if frame.get("event") == "settled":
                self.assertNotIn("error", frame["data"], frame)
                return events

    def until_host_gate(self):
        while True:
            frame = self.frames.get(timeout=45)
            if "hostCall" in frame:
                call = frame["hostCall"]
                if call["name"] == "host_gate":
                    return call["id"]
                self.proc.stdin.write(json.dumps({"hostResult": {"id": call["id"], "result": {}}}) + "\n")
                self.proc.stdin.flush()
            if frame.get("event") == "settled":
                self.fail("Source settled before gate: " + str(frame))

    def gate_params(self):
        return {"ctx": {"threadId": "gate", "runId": "gate"}, "modelId": "fixture-model", "prompt": "HOST_GATE_FIXTURE: wait on the host gate.", "inputIds": ["initial-input"], "hostTools": [{"name": "host_gate", "description": "A fixture gate", "parameters": {"type": "object", "properties": {}}}], "maxIterations": 4, "skillPolicy": {"enabled": True, "allowWrites": True}}

    def session_path(self, thread_id):
        return str(Path(self.tmp.name) / "sessions" / (hashlib.sha256(thread_id.encode()).hexdigest() + ".json"))

    def test_real_engine_creates_skill_with_full_frontmatter(self):
        hello = self.hello()
        self.assertEqual(hello["sourceCommit"], "c627ec84664d43e0b18b95d9d86d8963747d56c7")
        accepted = self.request("agent.start", {"ctx": {"runId": "fixture"}, "modelId": "fixture-model", "prompt": "Create the fixture skill.", "hostTools": [], "maxIterations": 4, "skillPolicy": {"enabled": True, "allowWrites": True}})
        self.assertTrue(accepted["accepted"])
        events = self.until_settled()
        settled = events[-1]["data"]
        self.assertEqual(settled["engineClass"], "run_agent.AIAgent")
        self.assertEqual(settled["result"]["final_response"], "Original Hermes executed the skill tool.")
        path = Path(self.tmp.name) / "skills/verified-source/SKILL.md"
        self.assertIn("retained: true", path.read_text(encoding="utf8"))
        report = self.request("skills.list", {})
        self.assertTrue(any(row["name"] == "verified-source" for row in report["skills"]))
        inspected = self.request("skills.inspect", {"name": "verified-source"})
        self.assertEqual(inspected["frontmatter"]["metadata"], {"retained": True})
        self.assertEqual(report["usage"]["verified-source"]["created_by"], "learn")

    def test_plain_answer_lane_removes_irrelevant_upstream_prompt_sections(self):
        self.hello(config={"agent": {"prompt_compression": True}, "tools": {"tool_search": {"enabled": "off"}}, "auxiliary": {"background_review": {"enabled": False}}})
        self.request("agent.start", {"ctx": {"threadId": "plain-shape", "runId": "one"}, "modelId": "fixture-model", "prompt": "PLAIN_LANE_SHAPE_FIXTURE Return JSON with key ok.", "systemPrompt": "plain lane system", "plainAnswerLane": True, "hostTools": [], "maxIterations": 2, "skillPolicy": {"enabled": False}, "sessionPath": self.session_path("plain-shape")})
        settled = self.until_settled()[-1]["data"]
        shape = json.loads(settled["result"]["final_response"])
        self.assertEqual(shape, {"identity": False, "help": False, "profile": False, "timestamp": False, "acpPreamble": False, "toolContract": False, "compactToolContract": False, "compactToolSchema": False, "compactConstraintSchema": False, "verboseToolSchema": False, "stableContinuationHeader": True, "trailingContinuationInstruction": False, "system": True, "user": True})
        self.request("agent.start", {"ctx": {"threadId": "full-shape", "runId": "two"}, "modelId": "fixture-model", "prompt": "PLAIN_LANE_SHAPE_FIXTURE Return JSON with key ok.", "systemPrompt": "full lane system", "hostTools": [], "maxIterations": 2, "skillPolicy": {"enabled": False}, "sessionPath": self.session_path("full-shape")})
        settled = self.until_settled()[-1]["data"]
        full_shape = json.loads(settled["result"]["final_response"])
        self.assertEqual(full_shape, {"identity": True, "help": True, "profile": True, "timestamp": True, "acpPreamble": False, "toolContract": False, "compactToolContract": False, "compactToolSchema": False, "compactConstraintSchema": False, "verboseToolSchema": False, "stableContinuationHeader": True, "trailingContinuationInstruction": False, "system": False, "user": True})
        tool_params = {"ctx": {"threadId": "tool-shape", "runId": "three"}, "modelId": "fixture-model", "prompt": "PLAIN_LANE_SHAPE_FIXTURE Return JSON with key ok.", "systemPrompt": "plain lane system", "plainAnswerLane": True, "hostTools": [
            {"name": "host_gate", "description": "A fixture gate", "parameters": {"type": "object", "additionalProperties": False, "required": ["edits", "path"], "properties": {"path": {"type": "string"}, "edits": {"minItems": 1, "maxItems": 100, "type": "array", "items": {"type": "object", "additionalProperties": False, "required": ["find", "replace"], "properties": {"find": {"type": "string", "minLength": 1, "maxLength": 100000}, "replace": {"type": "string", "maxLength": 100000}}}}}}},
            {"name": "repository_search", "description": "Fixed-string search granted UTF-8 files; bounded excerpts and hashes.", "parameters": {"additionalProperties": False, "type": "object", "required": ["query"], "properties": {"caseSensitive": {"type": "boolean"}, "maxMatches": {"maximum": 100, "minimum": 1, "type": "integer"}, "path": {"type": "string"}, "query": {"maxLength": 200, "type": "string"}}}},
        ], "maxIterations": 2, "skillPolicy": {"enabled": False}, "sessionPath": self.session_path("tool-shape")}
        self.request("agent.start", tool_params)
        tool_shape = json.loads(self.until_settled()[-1]["data"]["result"]["final_response"])
        self.assertFalse(tool_shape["acpPreamble"])
        self.assertTrue(tool_shape["toolContract"])
        self.assertTrue(tool_shape["compactToolContract"])
        self.assertTrue(tool_shape["compactToolSchema"])
        self.assertTrue(tool_shape["compactConstraintSchema"])
        self.assertFalse(tool_shape["verboseToolSchema"])
        fallback_params = dict(tool_params)
        fallback_params["ctx"] = {"threadId": "fallback-tool-shape", "runId": "four"}
        fallback_params["sessionPath"] = self.session_path("fallback-tool-shape")
        fallback_params["hostTools"] = tool_params["hostTools"] + [{"name": "nested_gate", "description": "A nested fixture gate", "parameters": {"type": "object", "additionalProperties": False, "properties": {"nested": {"type": "object", "oneOf": [{"type": "string"}], "properties": {"value": {"type": "string"}}}}}}]
        self.request("agent.start", fallback_params)
        fallback_shape = json.loads(self.until_settled()[-1]["data"]["result"]["final_response"])
        self.assertFalse(fallback_shape["compactToolContract"])
        self.assertTrue(fallback_shape["verboseToolSchema"])

    def test_scoped_coding_lane_caps_preparation_and_uses_fresh_receipt_inference(self):
        self.hello(config={"tools": {"tool_search": {"enabled": "off", "listing": "off"}}, "auxiliary": {"background_review": {"enabled": False}}})
        thread = "scoped-write"
        tools = [
            {"name": "repository_read", "description": "Read a repository file", "parameters": {"type": "object", "properties": {}}},
            {"name": "file_replace_prepare", "description": "Prepare a replacement", "parameters": {"type": "object", "properties": {}}},
        ]
        params = {"ctx": {"threadId": thread, "runId": "one"}, "modelId": "fixture-model", "prompt": "SCOPED_WRITE_FIXTURE", "hostTools": tools,
                  "maxIterations": 2, "skillPolicy": {"enabled": False}, "sessionPath": self.session_path(thread),
                  "answerLane": "scoped-coding", "plainAnswerLane": True}
        self.request("agent.start", params)
        first = self.until_settled()[-1]["data"]
        self.assertEqual(first["result"]["final_response"], "The replacement is prepared for approval. I will confirm the write receipt before calling it complete.", json.dumps({"calls": self.host_calls, "messages": first["result"].get("messages"), "result": {key: first["result"].get(key) for key in ("turn_exit_reason", "failed", "completed")}}, default=str)[:4000])
        self.assertTrue(first["result"]["completed"])
        self.assertEqual(first["result"]["turn_exit_reason"], "prepared_operation_handoff")
        for key in ("error", "failure_reason", "failure_retryable"):
            self.assertNotIn(key, first["result"])
        self.assertLess(self.host_calls.index("repository_read"), self.host_calls.index("file_replace_prepare"))
        saved = json.loads(Path(params["sessionPath"]).read_text(encoding="utf8"))
        initial_count = len(saved["messages"])
        self.assertEqual(saved["messages"][-1]["content"], first["result"]["final_response"])

        receipt = dict(params)
        receipt["ctx"] = {"threadId": thread, "runId": "two"}
        receipt["prompt"] = "SCOPED_RECEIPT_FIXTURE"
        receipt["plainAnswerFreshSession"] = True
        self.request("agent.start", receipt)
        second = self.until_settled()[-1]["data"]
        self.assertEqual(second["result"]["final_response"], "receipt sees original=0")
        saved = json.loads(Path(params["sessionPath"]).read_text(encoding="utf8"))
        self.assertEqual(len(saved["messages"]), initial_count + 2)
        self.assertEqual(saved["messages"][0]["content"], "SCOPED_WRITE_FIXTURE")
        self.assertEqual(saved["messages"][-2]["content"], "SCOPED_RECEIPT_FIXTURE")

    def test_scoped_coding_lane_canonicalizes_prepared_normal_completion(self):
        self.hello(config={"tools": {"tool_search": {"enabled": "off", "listing": "off"}}, "auxiliary": {"background_review": {"enabled": False}}})
        thread = "scoped-write-normal-completion"
        tools = [
            {"name": "repository_read", "description": "Read a repository file", "parameters": {"type": "object", "properties": {}}},
            {"name": "file_replace_prepare", "description": "Prepare a replacement", "parameters": {"type": "object", "properties": {}}},
        ]
        self.request("agent.start", {"ctx": {"threadId": thread, "runId": "one"}, "modelId": "fixture-model", "prompt": "SCOPED_WRITE_FIXTURE", "hostTools": tools,
                  "maxIterations": 3, "skillPolicy": {"enabled": False}, "sessionPath": self.session_path(thread),
                  "answerLane": "scoped-coding", "plainAnswerLane": True})
        result = self.until_settled()[-1]["data"]["result"]
        self.assertEqual(result["final_response"], "The replacement is prepared for approval. I will confirm the write receipt before calling it complete.")
        self.assertTrue(result["completed"])
        self.assertEqual(result["turn_exit_reason"], "prepared_operation_handoff")
        for key in ("error", "failure_reason", "failure_retryable"):
            self.assertNotIn(key, result)

    def test_project_coding_lane_stops_write_loop_immediately_after_successful_preparation(self):
        self.hello(config={"tools": {"tool_search": {"enabled": "off", "listing": "off"}}, "auxiliary": {"background_review": {"enabled": False}}})
        thread = "project-write-loop-stop"
        tools = [
            {"name": "repository_read", "description": "Read a repository file", "parameters": {"type": "object", "properties": {}}},
            {"name": "file_replace_prepare", "description": "Prepare a replacement", "parameters": {"type": "object", "properties": {}}},
        ]
        self.request("agent.start", {"ctx": {"threadId": thread, "runId": "one"}, "modelId": "fixture-model", "prompt": "SCOPED_WRITE_LOOP_FIXTURE", "hostTools": tools,
                  "maxIterations": 6, "skillPolicy": {"enabled": False}, "sessionPath": self.session_path(thread),
                  "answerLane": "project-coding", "plainAnswerLane": True})
        result = self.until_settled()[-1]["data"]["result"]
        self.assertEqual(result["final_response"], "The replacement is prepared for approval. I will confirm the write receipt before calling it complete.")
        self.assertEqual(result["turn_exit_reason"], "prepared_operation_handoff")
        self.assertEqual(self.host_calls.count("file_replace_prepare"), 1, self.host_calls)

    def test_project_coding_lane_stops_test_loop_immediately_after_successful_preparation(self):
        self.hello(config={"tools": {"tool_search": {"enabled": "off", "listing": "off"}}, "auxiliary": {"background_review": {"enabled": False}}})
        thread = "project-test-loop-stop"
        tools = [{"name": "repository_test_prepare", "description": "Prepare a repository test", "parameters": {"type": "object", "properties": {}}}]
        self.request("agent.start", {"ctx": {"threadId": thread, "runId": "one"}, "modelId": "fixture-model", "prompt": "SCOPED_TEST_LOOP_FIXTURE", "hostTools": tools,
                  "maxIterations": 6, "skillPolicy": {"enabled": False}, "sessionPath": self.session_path(thread),
                  "answerLane": "project-coding", "plainAnswerLane": True})
        result = self.until_settled()[-1]["data"]["result"]
        self.assertEqual(result["final_response"], "The repository test is prepared for approval. I will confirm the test receipt before calling it complete.")
        self.assertEqual(result["turn_exit_reason"], "prepared_operation_handoff")
        self.assertEqual(self.host_calls.count("repository_test_prepare"), 1, self.host_calls)

    def test_scoped_coding_lane_does_not_handoff_rejected_preparation(self):
        self.hello(config={"tools": {"tool_search": {"enabled": "off", "listing": "off"}}, "auxiliary": {"background_review": {"enabled": False}}})
        self.scoped_prepare_failed = True
        thread = "scoped-write-rejected"
        tools = [
            {"name": "repository_read", "description": "Read a repository file", "parameters": {"type": "object", "properties": {}}},
            {"name": "file_replace_prepare", "description": "Prepare a replacement", "parameters": {"type": "object", "properties": {}}},
        ]
        self.request("agent.start", {"ctx": {"threadId": thread, "runId": "one"}, "modelId": "fixture-model", "prompt": "SCOPED_WRITE_FIXTURE", "hostTools": tools,
                  "maxIterations": 2, "skillPolicy": {"enabled": False}, "sessionPath": self.session_path(thread),
                  "answerLane": "scoped-coding", "plainAnswerLane": True})
        result = self.until_settled()[-1]["data"]["result"]
        self.assertTrue(result["final_response"].startswith("unexpected scoped final"), result["final_response"])
        self.assertIn("maximum tool-iteration limit", result["final_response"])
        self.assertNotEqual(result["final_response"], "The replacement is prepared for approval. I will confirm the write receipt before calling it complete.")
        self.assertNotEqual(result.get("turn_exit_reason"), "prepared_operation_handoff")

    def test_real_streaming_emits_incremental_public_deltas_before_settlement(self):
        self.hello()
        self.request("agent.start", {"ctx": {"threadId": "streaming", "runId": "one"}, "modelId": "fixture-model", "prompt": "STREAM_SPLIT_FIXTURE", "hostTools": [], "maxIterations": 2, "skillPolicy": {"enabled": False}, "sessionPath": self.session_path("streaming")})
        events = self.until_settled()
        deltas = [event["data"]["args"][0] for event in events if event.get("event") == "assistant_delta" and event.get("data", {}).get("args") and isinstance(event["data"]["args"][0], str)]
        self.assertGreaterEqual(len(deltas), 2, events)
        self.assertEqual("".join(deltas), "Hello streamed")
        self.assertEqual(events[-1]["data"]["text"], "Hello streamed")

    def test_real_streaming_scrubs_inline_reasoning_before_public_deltas(self):
        self.hello()
        self.request("agent.start", {"ctx": {"threadId": "stream-reasoning", "runId": "one"}, "modelId": "fixture-model", "prompt": "STREAM_REASONING_FIXTURE", "hostTools": [], "maxIterations": 2, "skillPolicy": {"enabled": False}, "sessionPath": self.session_path("stream-reasoning")})
        events = self.until_settled()
        deltas = [event["data"]["args"][0] for event in events if event.get("event") == "assistant_delta" and event.get("data", {}).get("args") and isinstance(event["data"]["args"][0], str)]
        self.assertEqual("".join(deltas), "public answer", events)
        self.assertNotIn("private reasoning", "".join(deltas))

    def test_parent_instance_and_source_iteration_counter_survive_turns(self):
        self.hello()
        params = {"ctx": {"threadId": "retained", "runId": "one"}, "modelId": "fixture-model", "prompt": "Create the fixture skill.", "hostTools": [], "maxIterations": 4, "skillPolicy": {"enabled": True, "allowWrites": True}, "sessionPath": self.session_path("retained")}
        self.request("agent.start", params)
        first = self.until_settled()[-1]["data"]
        params["ctx"]["runId"] = "two"
        params["prompt"] = "Continue from the verified fixture."
        self.request("agent.start", params)
        second = self.until_settled()[-1]["data"]
        self.assertEqual(first["agentInstance"], second["agentInstance"])
        self.assertGreater(second["itersSinceSkill"], first["itersSinceSkill"])
        saved = json.loads(Path(params["sessionPath"]).read_text(encoding="utf8"))
        self.assertEqual(saved["messages"], self.request("agent.history", {})["messages"])
        self.assertEqual(saved["format"], "hermes-source-session-v1")

    def test_a_thread_continues_on_another_model_and_account_from_memory_and_from_disk(self):
        self.hello()
        def turn(thread, run, model, account, prompt):
            params = {"ctx": {"threadId": thread, "runId": run, "epoch": 1}, "modelId": model, "accountId": account, "prompt": prompt,
                      "hostTools": [], "skillPolicy": {"enabled": False}, "sessionPath": self.session_path(thread)}
            self.request("agent.start", params)
            self.until_settled()
            return json.loads(Path(params["sessionPath"]).read_text(encoding="utf8"))
        first = turn("switch", "one", "fixture-model", None, "PLAIN_REPLY_ONLY first question")
        second = turn("switch", "two", "other-model", "work", "PLAIN_REPLY_ONLY second question")
        self.assertEqual(second["messages"][:len(first["messages"])], first["messages"])
        self.assertEqual(second["ownership"]["accountId"], "work")
        # Another thread takes the worker, so the next turn has to read the saved file.
        other = turn("other", "one", "fixture-model", None, "PLAIN_REPLY_ONLY unrelated")
        self.assertNotIn("first question", json.dumps(other["messages"]))
        third = turn("switch", "three", "fixture-model", "home", "PLAIN_REPLY_ONLY third question")
        self.assertEqual(third["messages"][:len(second["messages"])], second["messages"])
        self.assertIn("third question", json.dumps(third["messages"]))

    def test_a_closed_app_keeps_the_message_and_the_step_it_was_working_on(self):
        self.hello()
        params = {**self.gate_params(), "sessionPath": self.session_path("gate")}
        params["ctx"]["epoch"] = 1
        self.request("agent.start", params)
        self.until_host_gate()
        saved = json.loads(Path(params["sessionPath"]).read_text(encoding="utf8"))
        self.assertIn("HOST_GATE_FIXTURE", json.dumps(saved["messages"]))
        self.assertIn("host_gate", json.dumps([message.get("tool_calls") for message in saved["messages"]]))

    def test_m04_progressive_hook_filters_host_schemas_at_the_original_acp_boundary(self):
        self.hello(config={"tools": {"tool_search": {"enabled": "off"}}, "auxiliary": {"background_review": {"enabled": False}}})
        self.m04_snapshot = {"names": ["m04_direct_fixture"]}
        names = ["m04_direct_fixture", "m04_deferred_fixture"]
        params = {
            "ctx": {"threadId": "m04-exposure", "runId": "m04-first", "epoch": 1},
            "sessionId": "m04-exposure", "modelId": "fixture-model", "accountId": None,
            "prompt": "M04_EXPOSURE_FIXTURE", "hostTools": [
                {"name": name, "description": "Synthetic host tool", "parameters": {"type": "object"}} for name in names
            ], "progressiveTools": True, "maxIterations": 2,
            "skillPolicy": {"enabled": False}, "sessionPath": self.session_path("m04-exposure"),
        }
        self.request("agent.start", params)
        events = self.until_settled()
        self.assertIn("$context.tools.snapshot", self.host_calls)
        self.assertEqual(events[-1]["data"]["text"], "M04 visibility: direct=1, deferred=0")
        self.m04_snapshot = {"names": names}
        params["ctx"] = {"threadId": "m04-exposure", "runId": "m04-second", "epoch": 2}
        self.request("agent.start", params)
        events = self.until_settled()
        self.assertEqual(events[-1]["data"]["text"], "M04 visibility: direct=1, deferred=1")

    def test_original_summary_compaction_executes_with_the_retained_dependency_subset(self):
        self.hello(config={"compression": {"enabled": True, "protect_first_n": 0, "protect_last_n": 4, "abort_on_summary_failure": True}, "auxiliary": {"background_review": {"enabled": False}}})
        history = [{"role": "user" if index % 2 == 0 else "assistant", "content": (f"Declared synthetic checkpoint {index}: approved edits retain their reviewed SHA and stale work needs new review. " * 8)} for index in range(12)]
        params = {"ctx": {"threadId": "compact-fixture", "runId": "first", "epoch": 1}, "modelId": "fixture-model", "accountId": None, "prompt": "PLAIN_REPLY_ONLY", "history": history, "hostTools": [], "maxIterations": 2, "skillPolicy": {"enabled": False}, "sessionPath": self.session_path("compact-fixture")}
        self.request("agent.start", params)
        self.until_settled()
        before = self.request("agent.history", {})["messages"]
        # The scripted ACP process owns every completion; this broker address is never used.
        result = self.request("agent.compact", {**params, "brokerURL": "http://127.0.0.1:1", "jobKey": "synthetic-unused"})
        errors = Path(self.tmp.name) / "logs/errors.log"
        self.assertTrue(result["compacted"], errors.read_text(encoding="utf8")[-6000:] if errors.exists() else result)
        self.assertLess(len(result["messages"]), len(before))
        self.assertEqual(result["messages"], json.loads(Path(params["sessionPath"]).read_text(encoding="utf8"))["messages"])
        self.assertEqual(self.host_calls, ["$transport.usage", "$transport.observation", "$transport.usage", "$transport.observation"])

    def test_m04_required_automatic_protection_preserves_original_user_and_tool_history(self):
        # Scripted usage forces the original engine's pressure branch; no real
        # provider, token accounting or host token-fit admission is claimed.
        self.transport_usage = {"inputTokens": 30000, "outputTokens": 4}
        self.hello(config={"compression": {"enabled": True, "threshold_tokens": 2000, "protect_first_n": 0, "protect_last_n": 2,
                                          "abort_on_summary_failure": True}, "auxiliary": {"background_review": {"enabled": False}}})
        history = [{"role": "user", "content": "M04_UNRESOLVED_AUTO_REQUIREMENT: retain this exact instruction until the user resolves it."},
                   {"role": "assistant", "content": None, "tool_calls": [{"id": "original-tool", "type": "function", "function": {"name": "host_gate", "arguments": "{}"}}]},
                   {"role": "tool", "tool_call_id": "original-tool", "content": "M04_EXACT_AUTO_SOURCE: selected source bytes 日本語, revision original-7."}]
        history += [{"role": "user" if index % 2 == 0 else "assistant", "content": (f"Older conversation turn {index}. Preserve approved work and exact source revisions. " * 32)} for index in range(12)]
        params = {"ctx": {"threadId": "auto-protected", "runId": "first", "epoch": 1}, "modelId": "fixture-model", "accountId": None,
                  "prompt": "PLAIN_REPLY_ONLY current user request", "history": history, "hostTools": [], "maxIterations": 2,
                  "skillPolicy": {"enabled": False}, "sessionPath": self.session_path("auto-protected"),
                  "automaticCompactionProtection": {"apiVersion": 1, "required": True}}
        # The original engine defers its first unanchored estimate. Prime its
        # native pressure state with the explicitly synthetic usage above.
        self.request("agent.start", {**params, "history": [], "prompt": "PLAIN_REPLY_ONLY prime native usage policy"})
        self.until_settled()
        params["ctx"] = {"threadId": "auto-protected", "runId": "protected", "epoch": 2}
        self.request("agent.start", params)
        events = self.until_settled()
        active = self.request("agent.history", {})["messages"]
        public = lambda message: {key: value for key, value in message.items() if not key.startswith("_")}
        retained = [public(message) for message in active]
        for message in history:
            self.assertIn(message, retained, "Unprotected automatic compaction discarded an exact original record")
        self.assertTrue(any(message.get("role") == "user" and message.get("content") == params["prompt"] for message in retained))
        refused = [event["data"] for event in events if event.get("event") == "compaction_refused"]
        self.assertTrue(refused, "The required automatic-compaction refusal was not reported: " + "".join(self.stderr[-30:]))
        self.assertTrue(all(value["status"] == "REFUSED" and value["reason"] == "AUTOMATIC_PROTECTION_UNAVAILABLE" for value in refused))
        self.assertEqual(json.loads(Path(params["sessionPath"]).read_text(encoding="utf8"))["messages"], active)
        self.assertNotIn("$context.compaction.commit", self.host_calls)
        self.assertFalse(list(Path(params["sessionPath"]).parent.glob("*.history-*.json")))
        # Dispose the original agent, then reopen the same immutable saved source.
        self.request("agent.dispose", {})
        resumed = {key: value for key, value in params.items() if key != "history"}
        resumed.update(ctx={"threadId": "auto-protected", "runId": "reopen", "epoch": 3}, prompt="PLAIN_REPLY_ONLY after reopen")
        self.request("agent.start", resumed)
        self.until_settled()
        reopened = [public(message) for message in self.request("agent.history", {})["messages"]]
        for message in retained:
            self.assertIn(message, reopened, "Reopening the session lost an original input or tool record")

    def automatic_direct_fixture(self, method):
        compression = {"enabled": True, "threshold_tokens": 200000, "protect_first_n": 0, "protect_last_n": 2,
                       "abort_on_summary_failure": True, "proactive_prune_tokens": 1,
                       "proactive_prune_min_result_chars": 100, "proactive_prune_min_reclaim_tokens": 1,
                       "micro_compact": method == "micro"}
        self.hello(config={"compression": compression, "auxiliary": {"background_review": {"enabled": False}}})
        self.transport_usage = {"inputTokens": 30000, "outputTokens": 4}
        self.gate_result = {"gate": "released"}
        history = [{"role": "user", "content": "M04_CONFIGURED_AUTO: exact unresolved source requirement."},
                   {"role": "assistant", "content": None, "tool_calls": [{"id": "old-call", "type": "function", "function": {"name": "host_gate", "arguments": "{}"}}]},
                   {"role": "tool", "tool_call_id": "old-call", "content": "ORIGINAL_SELECTED_TOOL_BYTES_日本語 " * 1000}]
        history += [{"role": "user" if index % 2 == 0 else "assistant", "content": f"Exact original turn {index}. " * 12} for index in range(8)]
        params = {"ctx": {"threadId": "direct-auto", "runId": method, "epoch": 1}, "modelId": "fixture-model", "accountId": None,
                  "prompt": "HOST_GATE_FIXTURE" if method == "prune" else "PLAIN_REPLY_ONLY", "history": history,
                  "hostTools": [{"name": "host_gate", "description": "Return the declared fixture result", "parameters": {"type": "object"}}],
                  "maxIterations": 3, "skillPolicy": {"enabled": False}, "sessionPath": self.session_path("direct-auto"),
                  "automaticCompactionProtection": {"apiVersion": 1, "required": True}}
        self.request("agent.start", params)
        events = self.until_settled()
        refusals = [event["data"] for event in events if event.get("event") == "compaction_refused"]
        self.assertTrue(any(value["method"] == method and value["status"] == "REFUSED" for value in refusals), refusals)
        messages = self.request("agent.history", {})["messages"]
        public = [{key: value for key, value in message.items() if not key.startswith("_")} for message in messages]
        for message in history:
            self.assertIn(message, public, "Configured native maintenance changed an exact original record")
        self.assertEqual(json.loads(Path(params["sessionPath"]).read_text(encoding="utf8"))["messages"], messages)
        self.assertNotIn("$context.compaction.commit", self.host_calls)

    def test_m04_required_protection_contains_configured_native_proactive_pruning(self):
        self.automatic_direct_fixture("prune")

    def test_m04_required_protection_contains_configured_native_post_turn_micro_compaction(self):
        self.automatic_direct_fixture("micro")

    def test_m04_admitted_system_instructions_reach_original_acp_and_changed_prefix_rebuilds_the_agent(self):
        self.hello()
        params = {"ctx": {"threadId": "m04-instructions", "runId": "one", "epoch": 1},
                  "modelId": "fixture-model", "accountId": None, "prompt": "M04_INSTRUCTION_FIXTURE",
                  "systemPrompt": "Host policy. M04_INSTRUCTION_ONE_SENTINEL", "hostTools": [], "maxIterations": 2,
                  "skillPolicy": {"enabled": False}, "sessionPath": self.session_path("m04-instructions")}
        self.request("agent.start", params)
        first = self.until_settled()[-1]["data"]
        self.assertEqual(first["text"], "Project instructions: first=1, second=0")
        before = self.request("agent.history", {})["messages"]
        params["systemPrompt"] = "Host policy. M04_INSTRUCTION_TWO_SENTINEL"
        params["ctx"] = {"threadId": "m04-instructions", "runId": "two", "epoch": 2}
        self.request("agent.start", params)
        second = self.until_settled()[-1]["data"]
        self.assertEqual(second["text"], "Project instructions: first=0, second=1")
        self.assertNotEqual(first["agentInstance"], second["agentInstance"])
        self.assertEqual(self.request("agent.history", {})["messages"][:len(before)], before)
        params["ctx"] = {"threadId": "m04-instructions", "runId": "three", "epoch": 3}
        self.request("agent.start", params)
        third = self.until_settled()[-1]["data"]
        self.assertEqual(third["agentInstance"], second["agentInstance"])
        self.assertEqual(third["text"], "Project instructions: first=0, second=1")

    def test_m04_original_request_cut_reuses_only_an_unchanged_native_prefix(self):
        self.hello()
        params = {"ctx": {"threadId": "m04-native-cut", "runId": "one", "epoch": 1},
                  "modelId": "fixture-model", "accountId": None, "prompt": "PLAIN_REPLY_ONLY private-first-input",
                  "systemPrompt": "Stable host policy.", "hostTools": [], "maxIterations": 2,
                  "skillPolicy": {"enabled": False}, "sessionPath": self.session_path("m04-native-cut"),
                  "contextCapture": {"apiVersion": 1, "bindingDigest": "a" * 64}}
        self.request("agent.start", params)
        first_events = self.until_settled()
        first = next(event["data"] for event in first_events if event.get("event") == "model_request")["nativeContextCut"]
        self.assertEqual(first["change"], "RESET")
        self.assertGreater(first["sourceCount"], 0)
        self.assertEqual(first["reusedSources"], 0)
        self.assertNotIn("private-first-input", json.dumps(first))
        params["ctx"] = {"threadId": "m04-native-cut", "runId": "two", "epoch": 2}
        params["prompt"] = "PLAIN_REPLY_ONLY private-next-input"
        self.request("agent.start", params)
        second_events = self.until_settled()
        second = next(event["data"] for event in second_events if event.get("event") == "model_request")["nativeContextCut"]
        self.assertEqual(second["change"], "APPEND")
        self.assertEqual(second["generation"], first["generation"])
        self.assertEqual(second["previousDigest"], first["revisionDigest"])
        self.assertEqual(second["reusedSources"], first["sourceCount"])
        self.assertEqual(len(second["sources"]), second["sourceCount"] - first["sourceCount"])
        self.assertNotIn("private-next-input", json.dumps(second))
        params["ctx"] = {"threadId": "m04-native-cut", "runId": "three", "epoch": 3}
        params["systemPrompt"] = "Changed approved instructions."
        params["contextCapture"]["bindingDigest"] = "b" * 64
        self.request("agent.start", params)
        third_events = self.until_settled()
        third = next(event["data"] for event in third_events if event.get("event") == "model_request")["nativeContextCut"]
        self.assertEqual(third["change"], "RESET")
        self.assertGreater(third["generation"], second["generation"])
        self.assertEqual(third["reusedSources"], 0)

    def test_source_cut_cas_rejects_stale_compact_and_applies_matching_digest(self):
        self.hello(config={"compression": {"enabled": True, "protect_first_n": 0, "protect_last_n": 4, "abort_on_summary_failure": True}, "auxiliary": {"background_review": {"enabled": False}}})
        history = [{"role": "user" if index % 2 == 0 else "assistant", "content": (f"CAS fixture segment {index}: the worker must refuse a stale digest and only replace the exact approved history. " * 8)} for index in range(12)]
        params = {"ctx": {"threadId": "compact-cas", "runId": "first", "epoch": 1}, "modelId": "fixture-model", "accountId": None, "prompt": "PLAIN_REPLY_ONLY", "history": history, "hostTools": [], "maxIterations": 2, "skillPolicy": {"enabled": False}, "sessionPath": self.session_path("compact-cas")}
        self.request("agent.start", params)
        self.until_settled()
        snapshot = self.request("agent.history", {})
        self.assertIn("historySha256", snapshot)
        expected = hashlib.sha256(json.dumps(snapshot["messages"], sort_keys=True, default=str).encode("utf8")).hexdigest()
        self.assertEqual(snapshot["historySha256"], expected)
        stale = self.request("agent.compact", {**params, "brokerURL": "http://127.0.0.1:1", "jobKey": "synthetic-unused", "expectedHistorySha256": hashlib.sha256(b"stale-source-cut").hexdigest()})
        self.assertFalse(stale["compacted"])
        self.assertTrue(stale["mismatch"])
        self.assertEqual(stale["historySha256"], expected)
        self.assertEqual(self.request("agent.history", {})["messages"], snapshot["messages"])
        self.assertEqual(json.loads(Path(params["sessionPath"]).read_text(encoding="utf8"))["messages"], snapshot["messages"])
        applied = self.request("agent.compact", {**params, "brokerURL": "http://127.0.0.1:1", "jobKey": "synthetic-unused", "expectedHistorySha256": expected})
        errors = Path(self.tmp.name) / "logs/errors.log"
        self.assertTrue(applied["compacted"], errors.read_text(encoding="utf8")[-6000:] if errors.exists() else applied)
        self.assertLess(len(applied["messages"]), len(snapshot["messages"]))
        self.assertEqual(applied["messages"], json.loads(Path(params["sessionPath"]).read_text(encoding="utf8"))["messages"])

    def protected_compaction_fixture(self, distinct_turns=True, extra_user_text="", abort_on_summary_failure=True, tool_output="M04_SOURCE_EVIDENCE: verified revision 7", include_old_prose=True, recent_user_extra=""):
        self.hello(config={"compression": {"enabled": True, "protect_first_n": 0, "protect_last_n": 2, "abort_on_summary_failure": abort_on_summary_failure}, "auxiliary": {"background_review": {"enabled": False}}})
        history = [{"role": "user", "content": "M04_UNRESOLVED_REQUIREMENT: retain the old API and evidence source src/api.ts revision 7." + extra_user_text}]
        if include_old_prose:
            for index in range(6):
                history += [{"role": "assistant", "content": f"Old explanatory paragraph {index}: " + "This completed investigation may be summarized. " * 80}]
                if distinct_turns:
                    history += [{"role": "user", "content": f"Completed question {index}; continue with the retained API constraint."}]
        history += [{"role": "assistant", "content": None, "tool_calls": [{"id": "m04-read", "type": "function", "function": {"name": "repository_read", "arguments": '{"resourceId":"approved"}'}}]},
                    {"role": "tool", "tool_call_id": "m04-read", "content": tool_output},
                    {"role": "user", "content": "M04_RECENT_USER: preserve this exact 日本語 text." + recent_user_extra}]
        params = {"ctx": {"threadId": "m04-protected", "runId": "first", "epoch": 1}, "modelId": "fixture-model", "accountId": None, "prompt": "PLAIN_REPLY_ONLY", "history": history,
                  "hostTools": [], "maxIterations": 2, "skillPolicy": {"enabled": False}, "sessionPath": self.session_path("m04-protected")}
        self.request("agent.start", params)
        self.until_settled()
        source = self.request("agent.history", {})
        last_user = max(index for index, message in enumerate(source["messages"]) if message.get("role") == "user")
        projected = [index for index, message in enumerate(source["messages"]) if message.get("role") == "tool" and index < last_user]
        kept = [index for index, message in enumerate(source["messages"]) if message.get("role") in ("system", "developer") or message.get("tool_calls") or index >= last_user]
        plan = {"version": 1, "candidateId": "candidate-protected", "owner": {"threadId": "m04-protected", "runId": "compact-run", "epoch": 2, "workspaceId": "workspace", "modelId": "fixture-model", "accountId": None,
                 "generation": 1, "instructionDigest": "b" * 64, "toolRegistryDigest": "c" * 64}, "sourceSha256": source["historySha256"], "retainedIndices": kept, "projectedToolResultIndices": projected,
                "references": [{"kind": "PENDING_APPROVAL", "id": "request:approval", "revision": 3, "digest": "d" * 64},
                               {"kind": "SOURCE_EVIDENCE", "id": "capture:source", "revision": "captured-file-revision-7", "digest": "e" * 64}], "maxRetainedBytes": 65536}
        protection = {"plan": plan, "planDigest": hashlib.sha256(json.dumps(plan, ensure_ascii=False, separators=(",", ":")).encode("utf8")).hexdigest()}
        compact = {**params, "brokerURL": "http://127.0.0.1:1", "jobKey": "synthetic-unused", "expectedHistorySha256": source["historySha256"], "compactionProtection": protection,
                   "compactionContext": {key: plan["owner"][key] for key in ("threadId", "runId", "epoch")}}
        return params, source, plan, compact

    def test_m04_protected_compaction_retains_exact_records_and_a_separate_original_archive(self):
        params, source, plan, compact = self.protected_compaction_fixture()
        applied = self.request("agent.compact", compact)
        receipt = applied.get("protection")
        self.assertIn("M04_UNRESOLVED_REQUIREMENT", json.dumps(applied["messages"]), "Native compaction discarded the unresolved user requirement")
        self.assertTrue(applied["compacted"], receipt)
        public = lambda message: {key: value for key, value in message.items() if not key.startswith("_")}
        after = [public(message) for message in applied["messages"]]
        position = 0
        for index in plan["retainedIndices"]:
            expected = public(source["messages"][index])
            self.assertIn(expected, after[position:], "Protected native record was lost or reordered")
            position = after.index(expected, position) + 1
        self.assertEqual(len(plan["projectedToolResultIndices"]), 1)
        projected_index = plan["projectedToolResultIndices"][0]
        self.assertEqual(source["messages"][projected_index]["tool_call_id"], "m04-read")
        projected = [message for message in after if message.get("role") == "tool" and message.get("tool_call_id") == "m04-read"]
        self.assertEqual(len(projected), 1)
        evidence = json.loads(projected[0]["content"])
        self.assertEqual(evidence["status"], "NATIVE_TOOL_RESULT_PROJECTION")
        self.assertEqual(evidence["tool_call_id"], "m04-read")
        self.assertEqual(evidence["recordRef"], "native-record:" + source["historySha256"] + ":" + str(projected_index))
        self.assertEqual(evidence["originalBytes"], len("M04_SOURCE_EVIDENCE: verified revision 7".encode("utf8")))
        self.assertEqual(evidence["contentDigest"], hashlib.sha256("M04_SOURCE_EVIDENCE: verified revision 7".encode("utf8")).hexdigest())
        self.assertIsNone(evidence["contextHandle"])
        self.assertNotIn("M04_SOURCE_EVIDENCE: verified revision 7", projected[0]["content"])
        self.assertIsInstance(receipt, dict, "Native application lacks a checked protection/archive receipt")
        self.assertEqual(receipt["status"], "APPLIED")
        self.assertEqual(receipt["sourceSha256"], source["historySha256"])
        self.assertIn("$context.compaction.commit", self.host_calls)
        self.assertIn("request:approval", json.dumps(applied["messages"]))
        self.assertIn("captured-file-revision-7", json.dumps(applied["messages"]))
        self.assertEqual(receipt["referenceCount"], 2)
        archive = Path(params["sessionPath"] + ".history-" + source["historySha256"] + ".json")
        self.assertEqual(json.loads(archive.read_text(encoding="utf8")), source["messages"])
        self.assertEqual(hashlib.sha256(archive.read_bytes()).hexdigest(), source["historySha256"])
        self.assertEqual(self.request("agent.history", {})["messages"], applied["messages"])
        self.assertEqual(json.loads(Path(params["sessionPath"]).read_text(encoding="utf8"))["messages"], applied["messages"])
        self.assertLess(receipt["afterBytes"], receipt["beforeBytes"])

    def test_m04_large_completed_tool_output_compacts_to_a_bounded_archive_projection(self):
        tool_output = "M04_LARGE_TOOL_OUTPUT: verified revision 7\n" + "x" * 70000
        _params, source, plan, compact = self.protected_compaction_fixture(tool_output=tool_output, include_old_prose=False)
        applied = self.request("agent.compact", compact)
        receipt = applied.get("protection")
        self.assertTrue(applied["compacted"], receipt)
        self.assertLess(receipt["retainedBytes"], 65536)
        self.assertLess(receipt["afterBytes"], receipt["beforeBytes"])
        projected = [message for message in applied["messages"] if message.get("role") == "tool" and message.get("tool_call_id") == "m04-read"]
        self.assertEqual(len(projected), 1)
        evidence = json.loads(projected[0]["content"])
        self.assertEqual(evidence["originalBytes"], len(tool_output.encode("utf8")))
        self.assertEqual(evidence["contentDigest"], hashlib.sha256(tool_output.encode("utf8")).hexdigest())
        self.assertEqual(evidence["recordRef"], "native-record:" + source["historySha256"] + ":" + str(plan["projectedToolResultIndices"][0]))
        self.assertNotIn(tool_output, projected[0]["content"])

    def test_m04_protection_refuses_opaque_revisions_for_pending_approvals(self):
        params, source, plan, compact = self.protected_compaction_fixture()
        calls = list(self.host_calls)
        plan["references"][0]["revision"] = "not-an-approval-revision"
        compact["compactionProtection"]["planDigest"] = hashlib.sha256(json.dumps(plan, ensure_ascii=False, separators=(",", ":")).encode("utf8")).hexdigest()
        failure = self.request("agent.compact", compact, error_code="ProtectionError")
        self.assertIn("SOURCE_MISMATCH", failure["message"])
        self.assertEqual(self.host_calls, calls)
        self.assertEqual(self.request("agent.history", {})["messages"], source["messages"])
        self.assertFalse(Path(params["sessionPath"] + ".history-" + source["historySha256"] + ".json").exists())

    def test_m04_protection_rejects_missing_or_overlapping_projection_evidence(self):
        params, source, plan, compact = self.protected_compaction_fixture()
        calls = list(self.host_calls)
        mutations = (
            ("missing", lambda: plan.pop("projectedToolResultIndices")),
            ("overlap", lambda: plan.__setitem__("projectedToolResultIndices", plan["retainedIndices"][:1])),
        )
        for mutation, mutate in mutations:
            with self.subTest(mutation=mutation):
                original = json.loads(json.dumps(plan))
                mutate()
                compact["compactionProtection"]["planDigest"] = hashlib.sha256(json.dumps(plan, ensure_ascii=False, separators=(",", ":")).encode("utf8")).hexdigest()
                failure = self.request("agent.compact", compact, error_code="ProtectionError")
                self.assertIn("SOURCE_MISMATCH", failure["message"])
                self.assertEqual(self.host_calls, calls)
                self.assertEqual(self.request("agent.history", {})["messages"], source["messages"])
                self.assertFalse(Path(params["sessionPath"] + ".history-" + source["historySha256"] + ".json").exists())
                plan.clear(); plan.update(original)

    def test_m04_protection_rejects_wrong_maintenance_run_and_epoch_before_summary(self):
        params, source, _plan, compact = self.protected_compaction_fixture()
        calls = list(self.host_calls)
        for key, value in (("runId", "wrong-maintenance"), ("epoch", 3)):
            with self.subTest(field=key):
                attempt = json.loads(json.dumps(compact))
                plan = attempt["compactionProtection"]["plan"]
                plan["owner"][key] = value
                attempt["compactionProtection"]["planDigest"] = hashlib.sha256(json.dumps(plan, ensure_ascii=False, separators=(",", ":")).encode("utf8")).hexdigest()
                failure = self.request("agent.compact", attempt, error_code="ProtectionError")
                self.assertIn("SOURCE_MISMATCH", failure["message"])
                self.assertEqual(self.host_calls, calls)
                self.assertEqual(self.request("agent.history", {})["messages"], source["messages"])
                self.assertFalse(Path(params["sessionPath"] + ".history-" + source["historySha256"] + ".json").exists())

    def test_m04_protection_requires_an_explicit_same_thread_maintenance_context(self):
        params, source, _plan, compact = self.protected_compaction_fixture()
        calls = list(self.host_calls)
        for context in (None, {**compact["compactionContext"], "threadId": "other-thread"}, {**compact["compactionContext"], "epoch": True}):
            with self.subTest(context=context):
                failure = self.request("agent.compact", {**compact, "compactionContext": context}, error_code="ProtectionError")
                self.assertIn("SOURCE_MISMATCH", failure["message"])
                self.assertEqual(self.host_calls, calls)
                self.assertEqual(self.request("agent.history", {})["messages"], source["messages"])
                self.assertFalse(Path(params["sessionPath"] + ".history-" + source["historySha256"] + ".json").exists())

    def test_m04_protection_cannot_replace_the_retained_source_context(self):
        params, source, _plan, compact = self.protected_compaction_fixture()
        calls = list(self.host_calls)
        for key, value in (("runId", "wrong-source-run"), ("epoch", 2)):
            with self.subTest(field=key):
                failure = self.request("agent.compact", {**compact, "ctx": {**compact["ctx"], key: value}}, error_code="PermissionError")
                self.assertIn("Maintenance context does not own this source session", failure["message"])
                self.assertEqual(self.host_calls, calls)
                self.assertEqual(self.request("agent.history", {})["messages"], source["messages"])
                self.assertFalse(Path(params["sessionPath"] + ".history-" + source["historySha256"] + ".json").exists())

    def test_m04_protection_refuses_when_native_normalization_makes_the_old_prose_part_of_a_required_tool_group(self):
        params, source, _plan, compact = self.protected_compaction_fixture(distinct_turns=False)
        refused = self.request("agent.compact", compact)
        self.assertFalse(refused["compacted"])
        self.assertEqual(refused["protection"]["reason"], "NO_REDUCTION")
        self.assertNotIn("$context.compaction.commit", self.host_calls)
        self.assertEqual(self.request("agent.history", {})["messages"], source["messages"])
        self.assertEqual(json.loads(Path(params["sessionPath"]).read_text(encoding="utf8"))["messages"], source["messages"])

    def test_m04_protection_refuses_changed_archive_after_host_commit_wait(self):
        params, source, _plan, compact = self.protected_compaction_fixture()
        archive = Path(params["sessionPath"] + ".history-" + source["historySha256"] + ".json")
        self.on_compaction_commit = lambda: archive.write_bytes(b"changed archived source")
        refused = self.request("agent.compact", compact)
        self.assertFalse(refused["compacted"])
        self.assertEqual(refused["protection"]["reason"], "ARCHIVE_FAILED")
        self.assertIsNone(refused["protection"]["archiveRef"])
        self.assertIsNone(refused["protection"]["archiveSha256"])
        self.assertIn("$context.compaction.commit", self.host_calls)
        self.assertEqual(self.request("agent.history", {})["messages"], source["messages"])
        self.assertEqual(json.loads(Path(params["sessionPath"]).read_text(encoding="utf8"))["messages"], source["messages"])

    def test_m04_archive_unavailable_refuses_before_summary_and_preserves_native_history(self):
        self.assert_archive_unavailable_refuses(abort_on_summary_failure=True)

    def test_m04_archive_unavailable_refuses_when_native_summary_fallback_is_enabled(self):
        self.assert_archive_unavailable_refuses(abort_on_summary_failure=False)

    def assert_archive_unavailable_refuses(self, abort_on_summary_failure):
        params, source, _plan, compact = self.protected_compaction_fixture(abort_on_summary_failure=abort_on_summary_failure)
        archive = Path(params["sessionPath"] + ".history-" + source["historySha256"] + ".json")
        archive.mkdir()
        calls = list(self.host_calls)
        refused = self.request("agent.compact", compact)
        self.assertFalse(refused["compacted"])
        self.assertEqual(refused["protection"]["status"], "REFUSED")
        self.assertEqual(refused["protection"]["reason"], "ARCHIVE_FAILED")
        self.assertIsNone(refused["protection"]["archiveRef"])
        self.assertIsNone(refused["protection"]["archiveSha256"])
        self.assertEqual(self.host_calls, calls, "An unavailable original archive must prevent summary spend and host commit")
        self.assertTrue(archive.is_dir(), "The refusing archive must not replace an existing path")
        self.assertEqual(self.request("agent.history", {})["messages"], source["messages"])
        self.assertEqual(json.loads(Path(params["sessionPath"]).read_text(encoding="utf8"))["messages"], source["messages"])

    def test_m04_protection_overflow_never_starts_summary_or_native_mutation(self):
        params, source, _plan, compact = self.protected_compaction_fixture(recent_user_extra="x" * 65536)
        calls = list(self.host_calls)
        failure = self.request("agent.compact", compact, error_code="ProtectionError")
        self.assertIn("PROTECTION_LIMIT", failure["message"])
        self.assertEqual(self.host_calls, calls)
        self.assertEqual(self.request("agent.history", {})["messages"], source["messages"])
        self.assertFalse(Path(params["sessionPath"] + ".history-" + source["historySha256"] + ".json").exists())

    def test_m04_required_checkpoint_failure_blocks_protected_summary_and_archive(self):
        params, source, _plan, compact = self.protected_compaction_fixture()
        compact["memoryCheckpoint"] = {"apiVersion": 2, "required": True}
        calls = len(self.host_calls)
        self.request("agent.compact", compact, error_code="RuntimeError")
        self.assertEqual(self.host_calls[calls:], ["$memory.checkpoint"])
        self.assertEqual(self.request("agent.history", {})["messages"], source["messages"])
        self.assertFalse(Path(params["sessionPath"] + ".history-" + source["historySha256"] + ".json").exists())

    def test_m04_revoked_commit_retains_the_archive_but_never_changes_active_native_history(self):
        params, source, _plan, compact = self.protected_compaction_fixture()
        self.compaction_commit = False
        refused = self.request("agent.compact", compact)
        self.assertFalse(refused["compacted"], "A revoked host owner reached native history mutation")
        self.assertEqual(refused["protection"]["status"], "REFUSED")
        self.assertEqual(refused["protection"]["reason"], "HOST_REVOKED")
        self.assertIn("$context.compaction.commit", self.host_calls)
        self.assertEqual(self.request("agent.history", {})["messages"], source["messages"])
        self.assertEqual(json.loads(Path(params["sessionPath"]).read_text(encoding="utf8"))["messages"], source["messages"])
        archive = Path(params["sessionPath"] + ".history-" + source["historySha256"] + ".json")
        self.assertEqual(json.loads(archive.read_text(encoding="utf8")), source["messages"])

    def test_completed_approved_write_reaches_original_post_edit_and_automatic_stop_gate(self):
        self.hello()
        project = Path(self.tmp.name) / "project"
        project.mkdir()
        path = project / "App.tsx"
        path.write_text('export const App = () => <button>Continue</button>;\n', encoding="utf-8")
        params = {"ctx": {"threadId": "approved-write", "runId": "prepare", "epoch": 1}, "sessionId": "approved-write", "modelId": "fixture-model", "accountId": None, "prompt": "PLAIN_REPLY_ONLY", "hostTools": [], "maxIterations": 4, "skillPolicy": {"enabled": False}, "sessionPath": self.session_path("approved-write"), "integrations": {"enabled": ["impeccable"]}, "projectRoot": str(project)}
        self.request("agent.start", params)
        first = self.until_settled()
        self.assertFalse(any(frame.get("event") == "integration_hook" for frame in first))
        origin = {**params["ctx"], "sessionPath": params["sessionPath"], "modelId": params["modelId"], "accountId": None, "projectId": "project", "workspaceId": "workspace", "projectRoot": str(project)}
        params["ctx"] = {"threadId": "approved-write", "runId": "receipt", "epoch": 2}
        params["inputIds"] = ["operation-result:approved"]
        receipt = {"operationId": "approved", "revision": 1, "inputId": params["inputIds"][0], "origin": origin, "delivery": params["ctx"], "path": str(path), "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "bytes": path.stat().st_size}
        params["completedWrites"] = [receipt]
        self.request("agent.start", params)
        events = self.until_settled()
        diagnostics = [frame["data"]["diagnostic"] for frame in events if frame.get("event") == "write_hook"]
        self.assertEqual([row["status"] for row in diagnostics], ["applied"], events)
        executions = [frame["data"] for frame in events if frame.get("event") == "integration_hook"]
        self.assertEqual([(row["event"], row["exitCode"]) for row in executions], [("PostToolUse", 0), ("Stop", 0)])
        self.assertEqual(events[-1]["data"]["engineClass"], "run_agent.AIAgent")
        # Reusing the delivery batch in another turn must not re-run a write hook.
        params["ctx"] = {"threadId": "approved-write", "runId": "stale", "epoch": 3}
        self.request("agent.start", params)
        replay = self.until_settled()
        self.assertFalse(any(frame.get("event") == "integration_hook" for frame in replay))
        self.assertEqual([frame["data"]["diagnostic"]["status"] for frame in replay if frame.get("event") == "write_hook"], ["stale"])
        # Valid custody with a freshly disabled integration gets an explicit skip.
        params["ctx"] = {"threadId": "approved-write", "runId": "disabled", "epoch": 4}
        receipt["origin"] = {**origin, "runId": "stale", "epoch": 3}
        receipt["delivery"] = params["ctx"]
        params["integrations"] = {"enabled": []}
        self.request("agent.start", params)
        disabled = self.until_settled()
        self.assertEqual([frame["data"]["diagnostic"]["status"] for frame in disabled if frame.get("event") == "write_hook"], ["disabled"])
        self.assertFalse(any(frame.get("event") == "integration_hook" for frame in disabled))

    def test_ten_plain_iterations_launch_the_original_review_fork(self):
        self.hello(review=True, managed_review=True)
        params = {"ctx": {"threadId": "cadence", "runId": "zero"}, "modelId": "fixture-model", "prompt": "PLAIN_REPLY_ONLY AUTO_SKILL_FIXTURE: respond briefly.", "hostTools": [], "skillPolicy": {"enabled": True, "allowWrites": True}}
        instance = None
        for index in range(10):
            params["ctx"]["runId"] = str(index)
            self.request("agent.start", params)
            events = self.until_settled()
            settled = events[-1]["data"]
            instance = instance or settled["agentInstance"]
            self.assertEqual(settled["agentInstance"], instance)
            if index < 9:
                self.assertEqual(settled["itersSinceSkill"], index + 1)
                self.assertFalse(any(e.get("ctx", {}).get("phase") == "background_review" for e in events))
        self.assertEqual(settled["itersSinceSkill"], 0)
        self.assertTrue(any(e.get("event") == "model_request" and e["ctx"]["phase"] == "background_review" for e in events), events)
        self.assertEqual(self.host_calls.count("$background.acquire"), 1)
        report = self.request("skills.list", {})
        self.assertEqual(report["usage"]["auto-source"]["created_by"], "agent")

    def test_original_atomic_batch_fuzzy_patch_and_ledger_rollback(self):
        self.hello()
        document = "---\nname: fixture-name\ndescription: Verify original skill operations.\nmetadata:\n  retained: true\n---\n\nalpha\n  beta\ngamma\n"
        operations = [{"action": "create", "name": "batch-" + str(i), "content": document.replace("fixture-name", "batch-" + str(i))} for i in range(20)]
        too_many = self.request("skills.manage", {"action": "", "name": "", "operations": operations + [{"action": "create", "name": "twenty-first", "content": document}]})
        self.assertFalse(too_many["success"])
        self.assertEqual(self.request("skills.list", {})["skills"], [])
        result = self.request("skills.manage", {"action": "", "name": "", "operations": operations})
        self.assertTrue(result["success"], result)
        patched = self.request("skills.manage", {"action": "patch", "name": "batch-0", "old_string": "alpha\n beta", "new_string": "updated"})
        self.assertTrue(patched["success"], patched)
        inspected = self.request("skills.inspect", {"name": "batch-0"})
        self.assertIn("updated", inspected["content"])
        self.assertEqual(inspected["frontmatter"]["metadata"], {"retained": True})
        entry = inspected["versions"][0]
        rolled = self.request("skills.rollback", {"id": entry["id"]})
        self.assertTrue(rolled["success"], rolled)
        self.assertIn("alpha\n  beta", self.request("skills.inspect", {"name": "batch-0"})["content"])

    def test_original_approval_store_replays_only_after_user_decides(self):
        self.hello(config={"skills": {"write_approval": True}, "auxiliary": {"background_review": {"enabled": False}}})
        self.request("agent.start", {"ctx": {"threadId": "approval", "runId": "approval"}, "modelId": "fixture-model", "prompt": "Create the fixture skill.", "hostTools": [], "maxIterations": 4, "skillPolicy": {"enabled": True, "allowWrites": True}})
        self.until_settled()
        self.assertFalse((Path(self.tmp.name) / "skills/verified-source/SKILL.md").exists())
        pending = self.request("skills.proposals", {})
        self.assertIn("retained: true", pending[0]["payload"]["operations"][0]["content"])
        decided = self.request("skills.decide", {"id": pending[0]["id"], "approve": True})
        self.assertTrue(decided["success"], decided)
        self.assertEqual(self.request("skills.proposals", {}), [])

    def test_actual_source_steering_ticket_reaches_a_model_request(self):
        self.hello()
        self.request("agent.start", self.gate_params())
        gate = self.until_host_gate()
        accepted = self.request("agent.followUp", {"prompt": "steer-original: retain the submitted correction.", "inputId": "steer-input"})
        self.assertTrue(accepted["accepted"])
        self.proc.stdin.write(json.dumps({"hostResult": {"id": gate, "result": {"gate": "released"}}}) + "\n")
        self.proc.stdin.flush()
        events = self.until_settled()
        self.assertEqual(events[-1]["data"]["text"], "Steer reached original source.")
        self.assertEqual(events[-1]["data"]["unconsumedInputIds"], [])
        self.assertTrue(any(e.get("event") == "model_request" and "steer-input" in e["data"]["inputIds"] for e in events), events)
        self.assertFalse(any(e.get("event") == "input_entered" for e in events))

    def test_source_cancel_waits_for_actual_turn_settlement(self):
        self.hello()
        self.request("agent.start", self.gate_params())
        self.until_host_gate()
        self.assertTrue(self.request("agent.cancel", {})["accepted"])
        events = self.until_settled()
        self.assertTrue(events[-1]["data"]["result"]["interrupted"], events[-1])

    def test_linked_skill_node_is_rejected_before_source_writes(self):
        self.hello()
        outside = Path(self.tmp.name) / "external.txt"
        outside.write_text("original", encoding="utf8")
        skills = Path(self.tmp.name) / "skills"
        skills.mkdir(exist_ok=True)
        os.link(outside, skills / "linked.txt")
        error = self.request("skills.manage", {"action": "create", "name": "refused", "content": "---\nname: refused\ndescription: Refuse linked namespaces.\n---\n\nNo writes.\n"}, error_code="PermissionError")
        self.assertIn("linked", error["message"].lower())
        self.assertEqual(outside.read_text(encoding="utf8"), "original")
        self.assertFalse((skills / "refused").exists())

    def test_explicit_user_save_applies_when_model_write_approval_is_enabled(self):
        self.hello(config={"skills": {"write_approval": True}})
        document = "---\nname: user-save\ndescription: Save explicitly authorized user edits.\n---\n\nUser-approved body.\n"
        saved = self.request("skills.manage", {"action": "create", "name": "user-save", "content": document})
        self.assertTrue(saved["success"])
        self.assertEqual(self.request("skills.proposals", {}), [])
        self.assertEqual(self.request("skills.inspect", {"name": "user-save"})["document"], document)

    def test_host_controls_pin_original_curator_and_preserve_existing_pin(self):
        self.hello()
        document = "---\nname: controlled\ndescription: Preserve host controls during curation.\n---\n\nKeep the verified procedure.\n"
        self.request("skills.manage", {"action": "create", "name": "controlled", "content": document})
        self.request("skills.flags", {"name": "controlled", "managed": True, "protected": True})
        usage_path = Path(self.tmp.name) / "skills/.usage.json"
        usage = json.loads(usage_path.read_text(encoding="utf8"))
        usage["controlled"]["created_at"] = "2000-01-01T00:00:00+00:00"
        usage_path.write_text(json.dumps(usage), encoding="utf8")
        self.request("skills.curate", {"consolidate": False})
        self.assertTrue((Path(self.tmp.name) / "skills/controlled/SKILL.md").is_file())
        self.request("skills.flags", {"name": "controlled", "protected": False})
        self.assertFalse(self.request("skills.inspect", {"name": "controlled"})["usage"]["pinned"])
        self.request("skills.flags", {"name": "controlled", "pinned": True})
        self.request("skills.flags", {"name": "controlled", "enabled": False})
        self.request("skills.flags", {"name": "controlled", "enabled": True})
        self.assertTrue(self.request("skills.inspect", {"name": "controlled"})["usage"]["pinned"])

    def test_original_curator_consolidation_reads_then_patches_an_eligible_skill(self):
        self.hello(config={"auxiliary": {"background_review": {"enabled": False}, "curator": {"provider": "harness", "model": "fixture-model"}}})
        document = "---\nname: curator-source\ndescription: Maintain verified source procedures.\n---\n\nCURATOR_ORIGINAL_PROCEDURE\n"
        created = self.request("skills.manage", {"action": "create", "name": "curator-source", "content": document})
        self.assertTrue(created["success"], created)
        adopted = self.request("skills.flags", {"name": "curator-source", "managed": True})
        self.assertTrue(adopted["success"], adopted)
        before = self.request("skills.inspect", {"name": "curator-source"})
        self.assertEqual(before["usage"]["created_by"], "agent")
        self.assertFalse(before["usage"]["pinned"])
        self.assertEqual(before["usage"]["state"], "active")
        owner = {"ctx": {"threadId": "curator", "runId": "curator"}, "modelId": "fixture-model", "hostTools": [], "skillPolicy": {"enabled": True, "allowWrites": True}}
        self.request("agent.start", {**owner, "prompt": "PLAIN_REPLY_ONLY: prepare the retained curator owner."})
        self.until_settled()
        events = []
        self.request("skills.curate", {**owner, "consolidate": True, "brokerURL": "http://127.0.0.1/unused", "jobKey": "fixture-curator"}, events=events)
        state = json.loads((Path(self.tmp.name) / "skills/.curator_state").read_text(encoding="utf8"))
        self.assertIn("last_report_path", state, state)
        report_dir = Path(state["last_report_path"])
        report = json.loads((report_dir / "run.json").read_text(encoding="utf8"))
        requests = [event for event in events if event.get("event") == "model_request"]
        self.assertEqual(len(requests), 3, report)
        self.assertTrue(all(event["ctx"]["phase"] == "background_review" for event in requests), requests)
        expected = document.replace("CURATOR_ORIGINAL_PROCEDURE", "Read the original skill before applying a verified patch.")
        path = Path(self.tmp.name) / "skills/curator-source/SKILL.md"
        self.assertEqual(path.read_text(encoding="utf8"), expected)
        self.assertEqual(self.request("skills.inspect", {"name": "curator-source"})["document"], expected)
        self.assertIsNone(report["llm_error"], report)
        self.assertEqual(report["model"], "fixture-model")
        self.assertEqual(report["provider"], "harness")
        self.assertEqual(report["llm_final"], "Curator source review completed.")
        self.assertEqual([call["name"] for call in report["tool_calls"]], ["skill_view", "skill_manage"])
        self.assertEqual(json.loads(report["tool_calls"][0]["arguments"]), {"name": "curator-source"})
        self.assertEqual(json.loads(report["tool_calls"][1]["arguments"])["action"], "patch")
        self.assertEqual(report["tool_call_counts"], {"skill_view": 1, "skill_manage": 1})
        self.assertIn("llm: Curator source review completed.", state["last_run_summary"])
        self.assertNotIn("LLM pass error", (report_dir / "REPORT.md").read_text(encoding="utf8"))

    def test_expected_source_state_refuses_stale_user_write(self):
        self.hello()
        document = "---\nname: compare-state\ndescription: Compare before saving.\n---\n\nOriginal.\n"
        self.request("skills.manage", {"action": "create", "name": "compare-state", "content": document})
        value = self.request("skills.inspect", {"name": "compare-state"})
        expected = {"documentHash": value["fileHashes"]["SKILL.md"], "fileHashes": value["fileHashes"], "enabled": True, "protected": False, "state": "active", "tip": value["versions"][0]["id"]}
        self.request("skills.manage", {"action": "patch", "name": "compare-state", "old_string": "Original.", "new_string": "Changed."})
        self.request("skills.manage", {"action": "patch", "name": "compare-state", "old_string": "Changed.", "new_string": "Stale overwrite.", "expected": {"compare-state": expected}}, error_code="STALE_SKILL")
        self.assertIn("Changed.", self.request("skills.inspect", {"name": "compare-state"})["document"])

    def test_current_host_protection_applies_to_an_ordinary_declared_name_alias(self):
        self.hello()
        document = "---\nname: declared-name\ndescription: Preserve an ordinary name alias.\n---\n\nOriginal.\n"
        self.request("skills.manage", {"action": "create", "name": "folder-name", "content": document})
        params = {"ctx": {"threadId": "alias", "runId": "first"}, "modelId": "fixture-model", "prompt": "PLAIN_REPLY_ONLY: respond briefly.", "hostTools": [], "maxIterations": 4, "skillPolicy": {"enabled": True, "allowWrites": True, "protectedNames": []}}
        self.request("agent.start", params)
        first = self.until_settled()[-1]["data"]
        self.request("skills.flags", {"name": "declared-name", "protected": True})
        params["ctx"]["runId"] = "second"
        params["prompt"] = "ALIAS_POLICY_FIXTURE: retain the current protection."
        self.request("agent.start", params)
        second = self.until_settled()[-1]["data"]
        self.assertEqual(first["agentInstance"], second["agentInstance"])
        self.assertEqual(second["text"], "Alias policy retained.")
        self.assertEqual(self.request("skills.inspect", {"name": "declared-name"})["document"], document)

    def test_bulk_snapshot_keeps_disabled_metadata_without_full_bodies(self):
        self.hello(config={"skills": {"disabled": ["catalog-check"]}})
        document = "---\nname: catalog-check\ndescription: Verify the metadata snapshot.\n---\n\nFull body stays on demand.\n"
        self.request("skills.manage", {"action": "create", "name": "catalog-check", "content": document})
        snapshot = self.request("skills.snapshot", {})
        self.assertEqual(snapshot["catalog"]["skills"][0]["name"], "catalog-check")
        row = snapshot["inspections"]["catalog-check"]
        self.assertNotIn("document", row)
        self.assertNotIn("content", row)
        actual = (Path(self.tmp.name) / "skills/catalog-check/SKILL.md").read_bytes()
        self.assertEqual(row["fileHashes"]["SKILL.md"], hashlib.sha256(actual).hexdigest())


if __name__ == "__main__":
    if sys.argv[-1:] == ["scripted-acp"]:
        scripted_acp()
    else:
        unittest.main()
