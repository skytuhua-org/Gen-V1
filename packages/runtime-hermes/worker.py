"""Private JSONL host for the unmodified, pinned Hermes engine.

This file supplies transport, host authority and DTO boundaries only. Agent loops,
learning, skill validation/mutation, review, curation and ledgers run upstream.
Launch with Python -I -S -B; dependencies are an explicit isolated target.
"""
from __future__ import annotations

import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import queue
import re
import re
import stat
import sys
import threading
import time
import traceback
import unicodedata
from types import SimpleNamespace
import uuid
from datetime import datetime, timezone
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "third-party/hermes-agent/upstream"
COMMIT = "c627ec84664d43e0b18b95d9d86d8963747d56c7"
CONTEXT_SPEC = importlib.util.spec_from_file_location("harness_context_capture", ROOT / "packages/runtime-hermes/context_capture.py")
CONTEXT = importlib.util.module_from_spec(CONTEXT_SPEC)
CONTEXT_SPEC.loader.exec_module(CONTEXT)
COMPACTION_SPEC = importlib.util.spec_from_file_location("harness_compaction_protection", ROOT / "packages/runtime-hermes/compaction_protection.py")
COMPACTION = importlib.util.module_from_spec(COMPACTION_SPEC)
COMPACTION_SPEC.loader.exec_module(COMPACTION)
MAX_FRAME_BYTES = 32 * 1024 * 1024
CONTROL_METHODS = {"agent.cancel", "agent.dispose"}
HOST_CALL_TIMEOUT_SECONDS = 120
SCOPED_WRITE_HANDOFF = "The replacement is prepared for approval. I will confirm the write receipt before calling it complete."
PROJECT_TEST_HANDOFF = "The repository test is prepared for approval. I will confirm the test receipt before calling it complete."
def scoped_prepared_replacement(message):
    if not isinstance(message, dict) or message.get("role") != "tool" or (message.get("tool_name") or message.get("name")) not in {"file_replace_prepare", "file_patch_prepare"}:
        return False
    content = message.get("content")
    if not isinstance(content, str):
        return False
    try:
        result = json.loads(content)
    except Exception:
        result = None
    if isinstance(result, dict):
        if result.get("kind") != "file.replace" or not isinstance(result.get("id"), str):
            return False
        return result.get("status") == "prepared" or "status" not in result
    # Tool-output truncation can cut the operation object before its terminal
    # status field. prepareOperation only emits a file.replace operation object
    # after successful preparation; precondition/tool failures use error
    # envelopes instead, so the operation identity and kind are affirmative.
    prefix = content[:4096]
    return bool(re.match(r'^\s*\{\s*"id"\s*:\s*"[^"]+"', prefix) and re.search(r'"kind"\s*:\s*"file\.replace"', prefix) and not re.search(r'"(?:success|error)"\s*:', prefix))
def project_prepared_test(message):
    if not isinstance(message, dict) or message.get("role") != "tool" or (message.get("tool_name") or message.get("name")) != "repository_test_prepare":
        return False
    content = message.get("content")
    if not isinstance(content, str):
        return False
    try:
        result = json.loads(content)
    except Exception:
        result = None
    if isinstance(result, dict):
        if result.get("kind") != "repository.test" or not isinstance(result.get("id"), str):
            return False
        return result.get("status") == "prepared" or "status" not in result
    prefix = content[:4096]
    return bool(re.match(r'^\s*\{\s*"id"\s*:\s*"[^"]+"', prefix) and re.search(r'"kind"\s*:\s*"repository\.test"', prefix) and not re.search(r'"(?:success|error)"\s*:', prefix))
STALE_PROJECT_READ_MIN_CHARS = 240
FILE_REPLACE_TERMINAL_RECEIPT = re.compile(r'operation\s+([^\s]+)\s+\(file\.replace\)\s+is\s+(succeeded|failed|cancelled|unknown)\.\s+Replacement path:\s*"([^"\r\n]+)"')

def terminal_file_replace_receipts(message):
    if not isinstance(message, dict) or message.get("role") != "user" or not isinstance(message.get("content"), str):
        return []
    return FILE_REPLACE_TERMINAL_RECEIPT.findall(message["content"])

def successful_file_replace_receipt_paths(message):
    return [path for _operation, status, path in terminal_file_replace_receipts(message) if status == "succeeded"]

def message_text_content(content):
    if isinstance(content, str):
        return content
    if isinstance(content, dict) and isinstance(content.get("text"), str):
        return content["text"]
    if isinstance(content, list):
        return "\n".join(item if isinstance(item, str) else item.get("text", "") for item in content if isinstance(item, str) or (isinstance(item, dict) and isinstance(item.get("text"), str)))
    return ""

def project_read_path(message):
    if not isinstance(message, dict) or message.get("role") != "tool":
        return None
    tool_name = message.get("tool_name") or message.get("name")
    if tool_name is not None and tool_name != "repository_read":
        return None
    content = message_text_content(message.get("content"))
    if len(content) < STALE_PROJECT_READ_MIN_CHARS:
        return None
    try:
        result = json.loads(content)
    except Exception:
        return None
    if not isinstance(result, dict) or not isinstance(result.get("value"), dict) or not isinstance(result["value"].get("path"), str):
        return None
    return result["value"]["path"]

def project_stale_read_elided_messages(messages):
    if not isinstance(messages, list):
        return messages
    receipts = []
    for index, message in enumerate(messages):
        for path in successful_file_replace_receipt_paths(message):
            receipts.append((index, path))
    if not receipts:
        return messages
    rendered = []
    changed = False
    for index, message in enumerate(messages):
        path = project_read_path(message)
        if path and any(receipt_index > index and receipt_path == path for receipt_index, receipt_path in receipts):
            try:
                content = json.loads(message_text_content(message.get("content")))
                content["value"]["text"] = "[stale pre-write repository_read elided; a later confirmed host write superseded this file state]"
                content["value"]["stalePreWriteReadElided"] = True
                replacement = dict(message)
                replacement["content"] = json.dumps(content, ensure_ascii=False, separators=(",", ":"))
                message = replacement
                changed = True
            except Exception:
                pass
        rendered.append(message)
    return rendered if changed else messages

STATE_TOOL_CALL_NAMES = {"file_replace_prepare", "file_patch_prepare", "repository_test_prepare"}
WRITE_STATE_TOOL_CALL_NAMES = {"file_replace_prepare", "file_patch_prepare"}
STATE_TOOL_INTERNAL_ARGUMENTS = {"resourceId", "baseSha256"}
STATE_TOOL_COMPACT_WRITE_MIN_CHARS = 240

def state_tool_call_arguments(call):
    if not isinstance(call, dict):
        return None
    function = call.get("function") if isinstance(call.get("function"), dict) else {}
    name = function.get("name") or call.get("name")
    if name not in STATE_TOOL_CALL_NAMES:
        return None
    arguments = function.get("arguments", call.get("arguments"))
    if isinstance(arguments, str):
        try:
            arguments = json.loads(arguments)
        except Exception:
            return None
    if not isinstance(arguments, dict):
        return None
    return name, {key: value for key, value in arguments.items() if key not in STATE_TOOL_INTERNAL_ARGUMENTS}

def state_call_key(call, message_index, call_index):
    identity = call.get("id") if isinstance(call, dict) else None
    return identity if isinstance(identity, str) and identity else str(message_index) + ":" + str(call_index)

def write_operation_id(message):
    if not isinstance(message, dict) or message.get("role") != "tool":
        return None
    content = message_text_content(message.get("content"))
    try:
        result = json.loads(content)
    except Exception:
        return None
    if isinstance(result, dict) and result.get("kind") == "file.replace" and isinstance(result.get("id"), str):
        return result["id"]
    return None

def write_payload_chars(arguments):
    content = arguments.get("content")
    total = len(content) if isinstance(content, str) else 0
    edits = arguments.get("edits")
    if isinstance(edits, list):
        for edit in edits:
            if isinstance(edit, dict):
                for key in ("find", "replace"):
                    value = edit.get(key)
                    if isinstance(value, str):
                        total += len(value)
    return total

def project_state_tool_call_rendered_messages(messages):
    if not isinstance(messages, list):
        return messages
    write_calls = {}
    for message_index, message in enumerate(messages):
        if isinstance(message, dict) and message.get("role") == "assistant" and isinstance(message.get("tool_calls"), list):
            for call_index, call in enumerate(message["tool_calls"]):
                parsed = state_tool_call_arguments(call)
                if not parsed or parsed[0] not in WRITE_STATE_TOOL_CALL_NAMES:
                    continue
                key = state_call_key(call, message_index, call_index)
                write_calls[key] = {"path": parsed[1].get("path"), "operationId": None, "settled": False, "settledIndex": None, "order": len(write_calls)}
        elif isinstance(message, dict) and message.get("role") == "tool":
            identity = message.get("tool_call_id")
            if identity in write_calls:
                write_calls[identity]["operationId"] = write_operation_id(message)
        else:
            for operation, status, path in terminal_file_replace_receipts(message):
                target = None
                for key, info in write_calls.items():
                    if not info["settled"] and info["operationId"] == operation:
                        target = key
                        break
                if target is None:
                    candidates = [key for key, info in write_calls.items() if not info["settled"] and info["path"] == path]
                    if len(candidates) == 1:
                        target = candidates[0]
                if target is not None and status == "succeeded":
                    write_calls[target]["settled"] = True
                    write_calls[target]["settledIndex"] = message_index
    assistant_after = [False] * len(messages)
    seen_assistant = False
    for index in range(len(messages) - 1, -1, -1):
        assistant_after[index] = seen_assistant
        message = messages[index]
        if isinstance(message, dict) and message.get("role") == "assistant":
            seen_assistant = True
    rendered = []
    changed = False
    for message_index, message in enumerate(messages):
        if isinstance(message, dict) and message.get("role") == "assistant" and isinstance(message.get("tool_calls"), list):
            entries = []
            for call_index, call in enumerate(message["tool_calls"]):
                parsed = state_tool_call_arguments(call)
                if parsed:
                    name, arguments = parsed
                    info = write_calls.get(state_call_key(call, message_index, call_index))
                    compaction_ready = info and info["settled"] and info["settledIndex"] is not None and assistant_after[info["settledIndex"]]
                    if name in WRITE_STATE_TOOL_CALL_NAMES and compaction_ready and write_payload_chars(arguments) >= STATE_TOOL_COMPACT_WRITE_MIN_CHARS:
                        # Keep exact successful write memory for the first post-receipt
                        # turn, then make it lazy memory. Failed/cancelled/unknown
                        # writes keep exact memory because re-reading cannot recover them.
                        arguments = {key: value for key, value in arguments.items() if key not in {"content", "edits"}}
                        arguments["terminalReceiptContentElided"] = True
                    entries.append(name + ": " + json.dumps(arguments, ensure_ascii=False, separators=(",", ":")))
            if entries:
                addition = "Prepared state-changing tool-call arguments for continuity; host receipts determine whether they took effect:\n" + "\n".join(entries)
                content = message_text_content(message.get("content"))
                replacement = dict(message)
                replacement["content"] = (content + "\n\n" if content else "") + addition
                message = replacement
                changed = True
        rendered.append(message)
    return rendered if changed else messages

FALSE_PREPARED_WRITE_CORRECTION = 'Host correction: the previous response claimed a replacement was prepared, but no file_replace_prepare or file_patch_prepare call returned a prepared operation after the latest user input. Continue the bounded repair with the required preparation tool, or report honestly what is blocking preparation. Never claim a prepared operation without that tool result.'
FALSE_PREPARED_TEST_CORRECTION = 'Host correction: the previous response claimed a repository test was prepared, but no repository_test_prepare call returned a prepared operation after the latest user input. Continue with the required preparation tool, or report honestly what is blocking preparation. Never claim a prepared operation without that tool result.'

def false_prepared_handoff_correction(result):
    if not isinstance(result, dict) or result.get("interrupted") or result.get("partial") or result.get("failed"):
        return None
    final = str(result.get("final_response") or "")
    if final not in {SCOPED_WRITE_HANDOFF, PROJECT_TEST_HANDOFF}:
        return None
    messages = result.get("messages") or []
    last_user = max((index for index, message in enumerate(messages) if isinstance(message, dict) and message.get("role") == "user"), default=-1)
    if final == SCOPED_WRITE_HANDOFF:
        if not any(index > last_user for index, message in enumerate(messages) if scoped_prepared_replacement(message)):
            return FALSE_PREPARED_WRITE_CORRECTION
        return None
    if not any(index > last_user for index, message in enumerate(messages) if project_prepared_test(message)):
        return FALSE_PREPARED_TEST_CORRECTION
    return None

def scoped_prepare_handoff_terminal(result):
    if not isinstance(result, dict) or result.get("interrupted") or result.get("partial"):
        return False
    reason = str(result.get("turn_exit_reason") or "")
    if reason == "pending_tool_result":
        return True
    if result.get("failed"):
        return False
    return reason.startswith("max_iterations_reached(") or reason.startswith("text_response(")
def canonicalize_scoped_prepared_result(result, incremental_persistence_failed=False):
    # The upstream finalizer can overwrite session_persistence_failed to
    # pending_tool_result after a trailing tool row; the live per-turn flag
    # preserves that lossy failure custody.
    if incremental_persistence_failed or not scoped_prepare_handoff_terminal(result):
        return False
    messages = result.get("messages") or []
    # Prepared operations remain in the resumed session history after their
    # executor receipts arrive. Only a preparation after the latest user input
    # belongs to this turn; otherwise every receipt continuation would be
    # overwritten with the original preparation handoff.
    last_user = max((index for index, message in enumerate(messages) if isinstance(message, dict) and message.get("role") == "user"), default=-1)
    write_indexes = [index for index, message in enumerate(messages) if scoped_prepared_replacement(message)]
    test_indexes = [index for index, message in enumerate(messages) if project_prepared_test(message)]
    write_prepared = bool(write_indexes) and max(write_indexes) > last_user
    test_prepared = bool(test_indexes) and max(test_indexes) > last_user
    if write_prepared == test_prepared:
        return False
    handoff = SCOPED_WRITE_HANDOFF if write_prepared else PROJECT_TEST_HANDOFF
    for message in reversed(messages):
        if isinstance(message, dict) and message.get("role") == "assistant":
            message["content"] = handoff
            break
    # Upstream stamps the pending-tool recovery as a loop_error before this host
    # boundary can recognize the prepared operation. A positive handoff is a
    # coherent non-failure terminal envelope, so those verdict fields must not
    # survive merely because `failed` was reset.
    for key in ("error", "failure_reason", "failure_retryable"):
        result.pop(key, None)
    result.update(final_response=handoff, completed=True, failed=False, partial=False, turn_exit_reason="prepared_operation_handoff")
    return True
BUNDLED_INTEGRATIONS = frozenset({"humanizer", "emil", "impeccable", "graphify", "promptfoo", "biome", "superpowers", "spec-kit", "context7", "ponytail"})
class SourceConflictError(RuntimeError):
    code = "STALE_SKILL"
class SkillSourceUnavailableError(ValueError):
    code = "SKILL_SOURCE_UNAVAILABLE"

    def __init__(self):
        super().__init__("The original source for this revision is no longer available.")
WIRE = sys.stdout
WIRE.reconfigure(encoding="utf-8", errors="strict", newline="\n")
sys.stdin.reconfigure(encoding="utf-8", errors="strict")
sys.stderr.reconfigure(encoding="utf-8", errors="replace")
# Upstream console output must never be confused with protocol frames.
sys.stdout = sys.stderr
WRITE_LOCK = threading.Lock()


def frame_data(frame):
    """One serializer and admission bound for captures and their emitted envelope."""
    data = json.dumps(frame, ensure_ascii=False, default=_json_default, allow_nan=False)
    # The client bounds the JSONL buffer, including the terminating newline.
    if len(data.encode("utf-8")) + 1 > MAX_FRAME_BYTES:
        raise ValueError("Worker response exceeds the 32MiB transport bound")
    return data


def emit(frame):
    data = frame_data(frame)
    with WRITE_LOCK:
        WIRE.write(data + "\n")
        WIRE.flush()


def _json_default(value):
    if isinstance(value, Path):
        return str(value)
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    raise TypeError(f"Non-JSON source value: {type(value).__name__}")


def parse_result(value):
    return json.loads(value) if isinstance(value, str) else value


def json_close_delimiter_index(text, delimiter, start=0):
    in_string = False
    escaped = False
    index = start
    while index < len(text):
        char = text[index]
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
        elif char == '"':
            in_string = True
        elif text.startswith(delimiter, index):
            return index
        index += 1
    return -1

def repair_final_json_missing_closers(text):
    if not isinstance(text, str) or not text.strip():
        return None
    stack = []
    in_string = False
    escaped = False
    for char in text:
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char in "{[":
            stack.append(char)
        elif char in "}]":
            if not stack or (char == "}" and stack[-1] != "{") or (char == "]" and stack[-1] != "["):
                return None
            stack.pop()
    if in_string or not stack:
        return None
    stripped = text.rstrip()
    if not stripped or stripped[-1] in "{[,:":    # a missing value/key is not a missing closer
        return None
    closers = "".join("}" if opener == "{" else "]" for opener in reversed(stack))
    repaired = text + closers
    try:
        json.loads(repaired)
    except Exception:
        return None
    return repaired

class ACPStreamParser:
    """Incremental admission filter for ACP text before Hermes may display it.

    Public text is emitted incrementally. XML and bare-JSON tool-call candidates stay
    buffered until the original Hermes parser can classify a complete object/block;
    malformed or incomplete protocol syntax is never released as public text.
    """
    OPEN = "<tool_call>"
    CLOSE = "</tool_call>"
    MAX_BUFFER = 1024 * 1024

    def __init__(self, extract_tool_calls):
        self.extract_tool_calls = extract_tool_calls
        self.decoder = json.JSONDecoder()
        self.buffer = ""
        self.in_tool = False
        self.invalid_object = None
        self.call_ids = set()

    def feed(self, text):
        if not isinstance(text, str) or not text:
            return []
        self.buffer += text
        if len(self.buffer.encode("utf-8", errors="ignore")) > self.MAX_BUFFER:
            raise ValueError("ACP stream protocol buffer exceeded its bounded limit")
        return self._drain(final=False)

    def flush(self):
        return self._drain(final=True)

    def _json_object_status(self, text):
        """Classify text starting at `{` as a complete, incomplete, or invalid JSON object prefix."""
        class NeedMore(Exception):
            pass
        class Invalid(Exception):
            pass

        def need(index):
            if index >= len(text):
                raise NeedMore()

        def skip(index):
            while index < len(text) and text[index] in " \t\r\n":
                index += 1
            return index

        def string(index):
            index += 1
            while True:
                need(index)
                char = text[index]
                if char == '"':
                    return index + 1
                if char == "\\":
                    index += 1
                    need(index)
                    escape = text[index]
                    if escape in '"\\/bfnrt':
                        index += 1
                        continue
                    if escape == "u":
                        for digit in range(index + 1, index + 5):
                            need(digit)
                            if text[digit] not in "0123456789abcdefABCDEF":
                                raise Invalid()
                        index += 5
                        continue
                    raise Invalid()
                if ord(char) < 32:
                    raise Invalid()
                index += 1

        def number(index):
            if text[index] == "-":
                index += 1
                need(index)
            if text[index] == "0":
                index += 1
            elif text[index] in "0123456789":
                while index < len(text) and text[index] in "0123456789":
                    index += 1
            else:
                raise Invalid()
            if index < len(text) and text[index] == ".":
                index += 1
                need(index)
                if text[index] not in "0123456789":
                    raise Invalid()
                while index < len(text) and text[index] in "0123456789":
                    index += 1
            if index < len(text) and text[index] in "eE":
                index += 1
                if index < len(text) and text[index] in "+-":
                    index += 1
                need(index)
                if text[index] not in "0123456789":
                    raise Invalid()
                while index < len(text) and text[index] in "0123456789":
                    index += 1
            return index

        def literal(index, word):
            for offset, char in enumerate(word):
                need(index + offset)
                if text[index + offset] != char:
                    raise Invalid()
            return index + len(word)

        def value(index, depth):
            if depth > 100:
                raise NeedMore()
            index = skip(index)
            need(index)
            char = text[index]
            if char == '"':
                return string(index)
            if char == "{":
                return obj(index, depth + 1)
            if char == "[":
                return array(index, depth + 1)
            if char == "t":
                return literal(index, "true")
            if char == "f":
                return literal(index, "false")
            if char == "n":
                return literal(index, "null")
            if char == "-" or char in "0123456789":
                return number(index)
            raise Invalid()

        def obj(index, depth):
            index = skip(index + 1)
            need(index)
            if text[index] == "}":
                return index + 1
            while True:
                index = skip(index)
                need(index)
                if text[index] != '"':
                    raise Invalid()
                index = string(index)
                index = skip(index)
                need(index)
                if text[index] != ":":
                    raise Invalid()
                index = value(index + 1, depth)
                index = skip(index)
                need(index)
                if text[index] == "}":
                    return index + 1
                if text[index] != ",":
                    raise Invalid()
                index += 1

        def array(index, depth):
            index = skip(index + 1)
            need(index)
            if text[index] == "]":
                return index + 1
            while True:
                index = value(index, depth)
                index = skip(index)
                need(index)
                if text[index] == "]":
                    return index + 1
                if text[index] != ",":
                    raise Invalid()
                index += 1

        try:
            return "complete", obj(0, 0)
        except NeedMore:
            return "incomplete", None
        except Invalid:
            return "invalid", None

    def _invalid_protocol_shape(self, text):
        """Recognize malformed bare-call envelopes without mistaking set/prose examples for protocol."""
        # The bare upstream call envelope has one canonical top-level order:
        # id?, type=function, then function. This small scanner is deliberately
        # tolerant of missing colons/commas and chunk-truncated prefixes: once a
        # canonical malformed prefix is visible, later bytes cannot be proven to
        # be prose. Complete nested/later markers and ordinary JavaScript values
        # such as functionName still fail this scan and remain public.
        def skip_space(index):
            while index < len(text) and text[index] in " \t\r\n":
                index += 1
            return index

        def quoted(index):
            if index >= len(text) or text[index] != '"':
                return None, index, False
            value = []
            index += 1
            escape = False
            while index < len(text):
                char = text[index]
                if escape:
                    value.append(char)
                    escape = False
                elif char == "\\":
                    escape = True
                elif char == '"':
                    return "".join(value), index + 1, True
                else:
                    value.append(char)
                index += 1
            return "".join(value), index, False

        def key_matches(value, complete, expected):
            return value == expected if complete else expected.startswith(value)

        def scan_type_value(index):
            if index >= len(text):
                return None, index
            if text[index] == '"':
                value, end, complete = quoted(index)
                if not key_matches(value, complete, "function"):
                    return False, end
                if not complete:
                    return None, end
                return True, skip_space(end)
            match = re.match(r'[A-Za-z_$][A-Za-z0-9_$]*', text[index:])
            if not match:
                return False, index
            token = match.group(0)
            end = index + len(token)
            if token != "function":
                # A chunk boundary can hide the rest of the exact literal, but a
                # complete longer identifier such as functionName is ordinary prose.
                if len(token) < len("function") and "function".startswith(token) and end == len(text):
                    return None, end
                return False, end
            return True, skip_space(end)

        def skip_space_and_comments(index):
            while True:
                index = skip_space(index)
                if text.startswith("//", index):
                    newline = text.find(chr(10), index + 2)
                    if newline < 0:
                        return index, False
                    index = newline + 1
                    continue
                if text.startswith("/*", index):
                    close = text.find("*/", index + 2)
                    if close < 0:
                        return index, False
                    index = close + 2
                    continue
                return index, True

        def js_identifier_start(char):
            if char in "$_":
                return True
            return unicodedata.category(char) in {"Lu", "Ll", "Lt", "Lm", "Lo", "Nl"}

        def js_identifier_part(char):
            if js_identifier_start(char) or char in "‌‍":
                return True
            return unicodedata.category(char) in {"Mn", "Mc", "Nd", "Pc"}

        def scan_function_expression(index):
            cursor, comments_complete = skip_space_and_comments(index)
            if not comments_complete:
                return None
            if cursor >= len(text):
                return None
            if text[cursor] == "*":
                cursor, comments_complete = skip_space_and_comments(cursor + 1)
                if not comments_complete:
                    return None
                if cursor >= len(text):
                    return None
            if text[cursor] == "(":
                return False
            if not js_identifier_start(text[cursor]):
                return True
            name_end = cursor + 1
            while name_end < len(text) and js_identifier_part(text[name_end]):
                name_end += 1
            if name_end == len(text):
                return None
            cursor, comments_complete = skip_space_and_comments(name_end)
            if not comments_complete:
                return None
            if cursor >= len(text):
                return None
            return False if text[cursor] == "(" else True

        def scan_function_key(index):
            if index >= len(text):
                return None
            if text[index] == ",":
                index = skip_space(index + 1)
                if index >= len(text):
                    return None
            key, end, complete = quoted(index)
            if key is None or not key_matches(key, complete, "function"):
                return True
            if not complete:
                return None
            index = skip_space(end)
            if index >= len(text):
                return None
            marker, comments_complete = skip_space_and_comments(end)
            if not comments_complete:
                return None
            # TypeScript optional keys and quoted JavaScript methods are ordinary
            # examples, not malformed protocol. Comments may appear before the
            # optional marker without changing that disproof.
            if marker < len(text) and text[marker] in "?(":
                return False
            if marker < len(text) and text[marker] == ":":
                value, value_comments_complete = skip_space_and_comments(marker + 1)
                if not value_comments_complete:
                    return None
                if value >= len(text):
                    return None
                if text[value] == "{":
                    return True
                match = re.match(r'[A-Za-z_$][A-Za-z0-9_$]*', text[value:])
                if match:
                    token = match.group(0)
                    token_end = value + len(token)
                    if token == "function":
                        return scan_function_expression(token_end)
                    if len(token) < len("function") and "function".startswith(token) and token_end == len(text):
                        return None
            # Once the canonical type/function key sequence is present, a missing
            # colon, missing value, or non-expression malformed value is still fail-closed
            # protocol syntax rather than public chat text.
            return True

        def scan_type_key(index):
            key, end, complete = quoted(index)
            if key is None or not key_matches(key, complete, "type"):
                return False
            index = skip_space(end)
            if index < len(text) and text[index] == ":":
                index = skip_space(index + 1)
            if index >= len(text):
                return None
            matched, index = scan_type_value(index)
            if matched is False:
                return False
            if matched is None:
                return None
            return scan_function_key(index)

        def scan_id_first(index):
            index = skip_space(index)
            if index < len(text) and text[index] == ":":
                index = skip_space(index + 1)
            if index >= len(text):
                return None
            value, end, complete = quoted(index)
            if value is None:
                return False
            index = skip_space(end)
            if index >= len(text):
                return None
            if text[index] == ",":
                index = skip_space(index + 1)
                if index >= len(text):
                    return None
            return scan_type_key(index)

        index = skip_space(1)
        key, end, complete = quoted(index)
        if key is None:
            return False
        if key_matches(key, complete, "id"):
            return scan_id_first(end)
        if key_matches(key, complete, "type"):
            return scan_type_key(index)
        return False

    def _scan_invalid_object(self, text, final=False):
        """Consume the balanced shape of an already invalid object candidate.

        This is deliberately structural rather than a JSON parse: nested braces
        remain example content even when a trailing comma or other syntax error
        made the outer object invalid. Strings still hide braces, because a
        brace inside a quoted example never starts a top-level call.
        """
        state = self.invalid_object

        def retain(piece):
            state["bytes"] += len(piece.encode("utf-8", errors="ignore"))
            if state["bytes"] > self.MAX_BUFFER:
                raise ValueError("ACP stream protocol buffer exceeded its bounded limit")
            state["parts"].append(piece)

        if state.get("closed"):
            # A malformed canonical object can be truncated by an early brace and
            # continue with its orphaned function key in the next bytes. Suppress
            # only the exact `"function":` object/array continuation shape. In
            # particular, a following valid bare call starts with `{` and must be
            # handed back to the normal JSON scanner, while prose that merely
            # quotes the word function must remain public. This probe is a small
            # persistent state machine: whitespace/prose evidence is retained for
            # exact release, but never rescanned for every incoming byte.
            def tail_probe_step(char):
                stage = state.setdefault("tail_stage", "start")
                if state.get("tail_probe_comment") == "line":
                    if char == "\n":
                        state["tail_probe_comment"] = None
                    return "incomplete", None
                if state.get("tail_probe_comment") == "block":
                    if state.get("tail_probe_block_star"):
                        if char == "/":
                            state["tail_probe_comment"] = None
                        state["tail_probe_block_star"] = char == "*"
                    else:
                        state["tail_probe_block_star"] = char == "*"
                    return "incomplete", None
                if state.get("tail_probe_slash"):
                    state["tail_probe_slash"] = False
                    if char == "/":
                        state["tail_probe_comment"] = "line"
                        return "incomplete", None
                    if char == "*":
                        state["tail_probe_comment"] = "block"
                        state["tail_probe_block_star"] = False
                        return "incomplete", None
                    return "mismatch", None
                if stage in ("start", "after_comma", "pre_colon", "pre_value") and char == "/":
                    state["tail_probe_slash"] = True
                    return "incomplete", None
                if stage in ("start", "after_comma"):
                    if char in " \t\r\n":
                        return "incomplete", None
                    if stage == "start" and char == ",":
                        state["tail_stage"] = "after_comma"
                        return "incomplete", None
                    expected = '"function"'
                    key_index = state.setdefault("tail_key_index", 0)
                    escape = state.setdefault("tail_key_escape", None)
                    if escape == "start":
                        if char != "u":
                            return "mismatch", None
                        state["tail_key_escape"] = "unicode"
                        state["tail_key_unicode_index"] = 0
                        return "incomplete", None
                    if escape == "unicode":
                        if key_index >= len(expected) - 1:
                            return "mismatch", None
                        digit = state.setdefault("tail_key_unicode_index", 0)
                        wanted = format(ord(expected[key_index]), "04x")[digit]
                        if char.lower() != wanted:
                            return "mismatch", None
                        digit += 1
                        if digit == 4:
                            key_index += 1
                            state["tail_key_index"] = key_index
                            state["tail_key_escape"] = None
                            state["tail_key_unicode_index"] = 0
                        else:
                            state["tail_key_unicode_index"] = digit
                        return "incomplete", None
                    if char == "\\" and 0 < key_index < len(expected) - 1:
                        state["tail_key_escape"] = "start"
                        return "incomplete", None
                    if char != expected[key_index]:
                        return "mismatch", None
                    key_index += 1
                    state["tail_key_index"] = key_index
                    if key_index == len(expected):
                        state["tail_stage"] = "pre_colon"
                    return "incomplete", None
                if stage == "pre_colon":
                    if char in " \t\r\n":
                        return "incomplete", None
                    if char != ":":
                        return "mismatch", None
                    state["tail_stage"] = "pre_value"
                    return "incomplete", None
                if char in " \t\r\n":
                    return "incomplete", None
                if char in "{[":
                    return "complete", char
                return "mismatch", None

            cursor = 0
            while cursor < len(text):
                status, opener = tail_probe_step(text[cursor])
                if status == "mismatch":
                    # Keep the disproving byte unconsumed. This preserves the
                    # opening brace of a valid following bare call for the normal
                    # parser while releasing only bytes already proven to be prose.
                    release = "".join(state["tail_probe_parts"])
                    self.invalid_object = None
                    return cursor, release or None
                state["tail_probe_parts"].append(text[cursor])
                state["tail_probe_bytes"] += len(text[cursor].encode("utf-8", errors="ignore"))
                if state["tail_probe_bytes"] > self.MAX_BUFFER:
                    raise ValueError("ACP stream protocol buffer exceeded its bounded limit")
                cursor += 1
                if status == "complete":
                    state["closed"] = False
                    state["tail_active"] = True
                    state["tail_stack"] = [opener]
                    state["tail_probe_parts"] = []
                    state["tail_probe_bytes"] = 0
                    state["tail_stage"] = "start"
                    state["tail_key_index"] = 0
                    state["tail_key_escape"] = None
                    state["tail_key_unicode_index"] = 0
                    state["tail_probe_comment"] = None
                    state["tail_probe_slash"] = False
                    state["tail_probe_block_star"] = False
                    end, release = self._scan_invalid_object(text[cursor:], final)
                    return cursor + end, release
            if final and state["tail_probe_parts"]:
                release = "".join(state["tail_probe_parts"])
                self.invalid_object = None
                return cursor, release or None
            return cursor, None

        for index, char in enumerate(text):
            if state["in_string"]:
                closing_quote = False
                if state["escape"]:
                    state["escape"] = False
                elif char == "\\":
                    state["escape"] = True
                elif char == '"':
                    state["in_string"] = False
                    closing_quote = True
                    if state.get("tail_string_value"):
                        state["tail_string_value"] = False
                        state["tail_after_root"] = True
                        state["tail_after_parts"] = []
                        state["tail_after_bytes"] = 0
                if state.get("tail_public_value"):
                    state["tail_public_parts"].append(char)
                    state["tail_public_bytes"] += len(char.encode("utf-8", errors="ignore"))
                    if state["tail_public_bytes"] > self.MAX_BUFFER:
                        raise ValueError("ACP stream protocol buffer exceeded its bounded limit")
                    if closing_quote and not state["tail_public_stack"]:
                        state["tail_public_expect"] = False
                        state["tail_public_scalar"] = False
                continue
            tail_owns_quote = state.get("tail_active") and (state.get("tail_after_root") or state.get("tail_comma_probe") or state.get("tail_key_probe") or state.get("tail_expect_value") or state.get("tail_public_value"))
            if char == '"' and not tail_owns_quote:
                state["in_string"] = True
            elif state.get("tail_active"):
                if state.get("tail_public_value"):
                    def capture_public(piece):
                        state["tail_public_parts"].append(piece)
                        state["tail_public_bytes"] += len(piece.encode("utf-8", errors="ignore"))
                        if state["tail_public_bytes"] > self.MAX_BUFFER:
                            raise ValueError("ACP stream protocol buffer exceeded its bounded limit")

                    if state.get("tail_public_expect"):
                        capture_public(char)
                        if char in " \t\r\n":
                            pass
                        elif char in "{[":
                            state["tail_public_stack"].append(char)
                            if len(state["tail_public_stack"]) > 1024:
                                raise ValueError("ACP stream protocol buffer exceeded its bounded limit")
                            state["tail_public_probe"] = char
                            state["tail_public_expect"] = False
                        elif char == '"':
                            state["in_string"] = True
                            state["tail_public_expect"] = False
                        else:
                            state["tail_public_scalar"] = True
                            state["tail_public_expect"] = False
                    elif state.get("tail_public_probe"):
                        capture_public(char)
                        if char in " \t\r\n":
                            pass
                        else:
                            probe = state["tail_public_probe"]
                            valid = char in '"}/' if probe == "{" else char in '"]{[tfn-0123456789/'
                            state["tail_public_probe"] = None
                            if valid:
                                if char == '"':
                                    state["in_string"] = True
                                    state["escape"] = False
                                elif char == "/":
                                    state["tail_public_probe_slash"] = True
                                elif char in "{[":
                                    state["tail_public_stack"].append(char)
                                    if len(state["tail_public_stack"]) > 1024:
                                        raise ValueError("ACP stream protocol buffer exceeded its bounded limit")
                                elif char in "}]":
                                    opener = "{" if char == "}" else "["
                                    if state["tail_public_stack"] and state["tail_public_stack"][-1] == opener:
                                        state["tail_public_stack"].pop()
                            else:
                                # An object/array opener followed by a token that cannot
                                # start JSON is ordinary prose, not a structural example.
                                # End it at the first whitespace boundary instead of
                                # keeping the rest of the reply inside the opener.
                                state["tail_public_stack"] = []
                                state["tail_public_scalar"] = True
                    elif state.get("tail_public_scalar"):
                        if char in " \t\r\n":
                            release = "".join(state["tail_public_parts"])
                            self.invalid_object = None
                            return index, release or None
                        capture_public(char)
                    elif state["tail_public_stack"]:
                        capture_public(char)
                        process_structure = True
                        if state.get("tail_public_probe_slash"):
                            state["tail_public_probe_slash"] = False
                            process_structure = False
                            if char == "/":
                                state["tail_public_comment"] = "line"
                            elif char == "*":
                                state["tail_public_comment"] = "block"
                                state["tail_public_block_star"] = False
                            else:
                                # A slash-led token that is not a comment cannot be
                                # valid JSON structure. Treat the opener as bounded
                                # prose instead of letting it hold later reply bytes.
                                state["tail_public_stack"] = []
                                state["tail_public_scalar"] = True
                        elif state.get("tail_public_comment") == "line":
                            if char == "\n":
                                state["tail_public_comment"] = None
                            process_structure = False
                        elif state.get("tail_public_comment") == "block":
                            if state.get("tail_public_block_star"):
                                if char == "/":
                                    state["tail_public_comment"] = None
                                state["tail_public_block_star"] = char == "*"
                            else:
                                state["tail_public_block_star"] = char == "*"
                            process_structure = False
                        elif state.get("tail_public_slash"):
                            commentable = state.get("tail_public_slash_commentable")
                            state["tail_public_slash"] = False
                            state["tail_public_slash_commentable"] = False
                            if commentable and char == "/":
                                state["tail_public_comment"] = "line"
                                process_structure = False
                            elif commentable and char == "*":
                                state["tail_public_comment"] = "block"
                                state["tail_public_block_star"] = False
                                process_structure = False
                        elif char == "/":
                            parts = state["tail_public_parts"]
                            previous = parts[-2] if len(parts) >= 2 else ""
                            commentable = previous in " \t\r\n{[,"
                            if previous == ":":
                                cursor = len(parts) - 3
                                while cursor >= 0 and parts[cursor] in " \t\r\n":
                                    cursor -= 1
                                # A colon can belong to a quoted object key or to an
                                # unquoted URL scheme. Only the key colon may introduce
                                # a comment; `http://` must remain ordinary text.
                                commentable = cursor >= 0 and parts[cursor] == '"'
                            state["tail_public_slash"] = True
                            state["tail_public_slash_commentable"] = commentable
                            process_structure = False
                        if process_structure:
                            if char == '"':
                                state["in_string"] = True
                                state["escape"] = False
                            elif char in "{[":
                                state["tail_public_stack"].append(char)
                                if len(state["tail_public_stack"]) > 1024:
                                    raise ValueError("ACP stream protocol buffer exceeded its bounded limit")
                            elif char in "}]":
                                opener = "{" if char == "}" else "["
                                match = None
                                for position in range(len(state["tail_public_stack"]) - 1, -1, -1):
                                    if state["tail_public_stack"][position] == opener:
                                        match = position
                                        break
                                if match is not None:
                                    del state["tail_public_stack"][match:]
                    else:
                        # A structured or quoted public example is complete once
                        # ordinary whitespace follows it. Keep malformed commas and
                        # immediate suffix bytes inert until that boundary; they may
                        # still be part of the damaged envelope fragment.
                        if char in " \t\r\n":
                            release = "".join(state["tail_public_parts"])
                            self.invalid_object = None
                            return index, release or None
                        capture_public(char)
                elif state.get("tail_key_probe"):
                    if state.get("tail_key_stage") == "post_string":
                        if char in " \t\r\n":
                            state["tail_key_parts"].append(char)
                            state["tail_key_bytes"] += len(char.encode("utf-8", errors="ignore"))
                        elif char == ":":
                            # Only exact tool-envelope keys are protocol evidence.
                            # Other quoted labels remain ordinary prose even when
                            # followed by a colon.
                            probe_token = "".join(state["tail_key_parts"]).lstrip()
                            try:
                                probe_key, _probe_end = self.decoder.raw_decode(probe_token)
                            except json.JSONDecodeError:
                                probe_key = None
                            if probe_key not in {"id", "type", "function", "name", "arguments"}:
                                release = "".join(state["tail_comma_parts"] + state["tail_key_parts"]) + ":"
                                state["tail_key_probe"] = False
                                state["tail_key_parts"] = []
                                state["tail_key_bytes"] = 0
                                state["tail_key_stage"] = "string"
                                state["tail_key_escape"] = False
                                state["tail_comma_probe"] = False
                                state["tail_comma_parts"] = []
                                state["tail_comma_bytes"] = 0
                                state["tail_after_root"] = False
                                state["tail_public_value"] = True
                                state["tail_public_parts"] = []
                                state["tail_public_bytes"] = 0
                                state["tail_public_expect"] = True
                                state["tail_public_scalar"] = False
                                state["tail_public_stack"] = []
                                state["tail_public_probe"] = None
                                state["tail_public_probe_slash"] = False
                                state["tail_public_comment"] = None
                                state["tail_public_slash"] = False
                                state["tail_public_slash_commentable"] = False
                                state["tail_public_block_star"] = False
                                end, tail_release = self._scan_invalid_object(text[index + 1:], final)
                                if tail_release:
                                    release += tail_release
                                return index + 1 + end, release or None
                            # Suppress the probe evidence and parse its value with
                            # the normal continuation-value states below.
                            state["tail_key_probe"] = False
                            state["tail_key_parts"] = []
                            state["tail_key_bytes"] = 0
                            state["tail_key_stage"] = "string"
                            state["tail_key_escape"] = False
                            state["tail_comma_probe"] = False
                            state["tail_comma_parts"] = []
                            state["tail_comma_bytes"] = 0
                            state["tail_after_root"] = False
                            state["tail_expect_value"] = True
                        else:
                            release = "".join(state["tail_comma_parts"] + state["tail_key_parts"])
                            self.invalid_object = None
                            return index, release or None
                    else:
                        state["tail_key_parts"].append(char)
                        state["tail_key_bytes"] += len(char.encode("utf-8", errors="ignore"))
                        if state.get("tail_key_escape"):
                            state["tail_key_escape"] = False
                        elif char == "\\":
                            state["tail_key_escape"] = True
                        elif char == '"':
                            state["tail_key_stage"] = "post_string"
                    if state["tail_key_bytes"] > self.MAX_BUFFER:
                        raise ValueError("ACP stream protocol buffer exceeded its bounded limit")
                elif state.get("tail_comma_probe"):
                    if char in " \t\r\n":
                        state["tail_comma_parts"].append(char)
                        state["tail_comma_bytes"] += len(char.encode("utf-8", errors="ignore"))
                        if state["tail_comma_bytes"] > self.MAX_BUFFER:
                            raise ValueError("ACP stream protocol buffer exceeded its bounded limit")
                    elif char == '"':
                        state["tail_comma_probe"] = False
                        state["tail_key_probe"] = True
                        state["tail_key_parts"] = [char]
                        state["tail_key_bytes"] = 1
                        state["tail_key_stage"] = "string"
                        state["tail_key_escape"] = False
                    else:
                        # After a cleanly balanced value a comma is ordinary prose
                        # unless it is followed by another quoted envelope key.
                        release = "".join(state["tail_comma_parts"])
                        self.invalid_object = None
                        return index, release or None
                elif state.get("tail_after_root"):
                    if char in " \t\r\n":
                        state["tail_after_parts"].append(char)
                        state["tail_after_bytes"] += len(char.encode("utf-8", errors="ignore"))
                        if state["tail_after_bytes"] > self.MAX_BUFFER:
                            raise ValueError("ACP stream protocol buffer exceeded its bounded limit")
                    elif char == ",":
                        if state.get("tail_damaged") and state.get("tail_array_continuation"):
                            state["tail_after_parts"] = []
                            state["tail_after_bytes"] = 0
                            state["tail_after_root"] = False
                            state["tail_expect_value"] = True
                        else:
                            state["tail_comma_probe"] = True
                            state["tail_comma_parts"] = state["tail_after_parts"] + [char]
                            state["tail_comma_bytes"] = sum(len(piece.encode("utf-8", errors="ignore")) for piece in state["tail_comma_parts"])
                            state["tail_after_parts"] = []
                            state["tail_after_bytes"] = 0
                    elif char in "}]":
                        # Extra structural closers are still malformed protocol
                        # evidence, not public reply text. Once the interrupted
                        # array's closer arrives, however, comma recovery is no
                        # longer inside that array.
                        state["tail_damaged"] = True
                        if char == "]":
                            if state.get("tail_array_depth", 0) > 0:
                                state["tail_array_depth"] -= 1
                            else:
                                state["tail_array_continuation"] = False
                        state["tail_after_parts"] = []
                        state["tail_after_bytes"] = 0
                    elif char == '"':
                        state["tail_key_probe"] = True
                        state["tail_key_parts"] = state["tail_after_parts"] + [char]
                        state["tail_key_bytes"] = sum(len(piece.encode("utf-8", errors="ignore")) for piece in state["tail_key_parts"])
                        state["tail_key_stage"] = "string"
                        state["tail_key_escape"] = False
                        state["tail_after_parts"] = []
                        state["tail_after_bytes"] = 0
                    else:
                        # A non-structural byte proves the damaged continuation is
                        # over. Preserve that byte for the ordinary scanner, but
                        # release any whitespace probed while determining whether
                        # the malformed value continued after a comma.
                        release = "".join(state["tail_after_parts"])
                        self.invalid_object = None
                        return index, release or None
                elif state.get("tail_expect_value"):
                    if char in " \t\r\n":
                        pass
                    elif char in "{[":
                        state["tail_expect_value"] = False
                        if char == "[" and state.get("tail_array_continuation"):
                            state["tail_array_depth"] += 1
                        state["tail_stack"].append(char)
                        if len(state["tail_stack"]) > 1024:
                            raise ValueError("ACP stream protocol buffer exceeded its bounded limit")
                    elif char in "]}":
                        # In an interrupted array a closer where the next value
                        # should start is evidence that the array ended, not a
                        # scalar entry. Retire array continuation at that point.
                        state["tail_expect_value"] = False
                        state["tail_damaged"] = True
                        if char == "]":
                            if state.get("tail_array_depth", 0) > 0:
                                state["tail_array_depth"] -= 1
                            else:
                                state["tail_array_continuation"] = False
                        state["tail_after_root"] = True
                        state["tail_after_parts"] = []
                        state["tail_after_bytes"] = 0
                    elif char == '"':
                        state["tail_expect_value"] = False
                        state["in_string"] = True
                        state["tail_string_value"] = True
                    else:
                        state["tail_expect_value"] = False
                        state["tail_scalar"] = True
                elif state.get("tail_scalar"):
                    if char == ",":
                        state["tail_scalar"] = False
                        if state.get("tail_array_continuation"):
                            state["tail_expect_value"] = True
                        else:
                            state["tail_comma_probe"] = True
                            state["tail_comma_parts"] = [char]
                            state["tail_comma_bytes"] = 1
                            state["tail_after_root"] = False
                            state["tail_after_parts"] = []
                            state["tail_after_bytes"] = 0
                    elif char in "]}":
                        state["tail_scalar"] = False
                        if char == "]":
                            if state.get("tail_array_depth", 0) > 0:
                                state["tail_array_depth"] -= 1
                            else:
                                state["tail_array_continuation"] = False
                        state["tail_after_root"] = True
                        state["tail_after_parts"] = []
                        state["tail_after_bytes"] = 0
                    elif char in " \t\r\n":
                        state["tail_scalar"] = False
                        state["tail_after_root"] = True
                        state["tail_after_parts"] = [char]
                        state["tail_after_bytes"] = len(char.encode("utf-8", errors="ignore"))
                elif char in "{[":
                    if char == "[" and state.get("tail_array_continuation"):
                        state["tail_array_depth"] += 1
                    state["tail_stack"].append(char)
                    if len(state["tail_stack"]) > 1024:
                        raise ValueError("ACP stream protocol buffer exceeded its bounded limit")
                elif char in "}]" and state["tail_stack"]:
                    # A mismatched closer still names the container it was trying
                    # to close. Treat it as closing the nearest matching opener
                    # and discard any unclosed inner containers as malformed
                    # interior. Ending suppression at the mismatch itself would
                    # let comma-separated array entries execute as bare calls,
                    # while only popping the innermost container can leave the
                    # root object open forever and swallow the public reply. The
                    # after-root probe above distinguishes those two cases.
                    opener = "{" if char == "}" else "["
                    match = None
                    for position in range(len(state["tail_stack"]) - 1, -1, -1):
                        if state["tail_stack"][position] == opener:
                            match = position
                            break
                    if match is not None:
                        discarded = state["tail_stack"][match + 1:]
                        if match != len(state["tail_stack"]) - 1:
                            state["tail_damaged"] = True
                            discarded_arrays = discarded.count("[")
                            if discarded_arrays:
                                if not state.get("tail_array_continuation"):
                                    # The outermost damaged array is the continuation
                                    # itself; additional arrays are nested closers that
                                    # must not retire that continuation early.
                                    state["tail_array_depth"] = max(0, discarded_arrays - 1)
                                state["tail_array_continuation"] = True
                        if char == "]" and state.get("tail_array_depth", 0) > 0:
                            state["tail_array_depth"] -= 1
                        del state["tail_stack"][match:]
                    else:
                        # A closer with no matching opener cannot be part of a
                        # balanced value. Treat it as the end of the damaged
                        # fragment instead of leaving the root container open
                        # forever; the after-root probe still suppresses a
                        # comma-separated malformed continuation.
                        array_count = state["tail_stack"].count("[")
                        had_array = array_count > 0
                        state["tail_damaged"] = True
                        if char == "]" or had_array:
                            if not state.get("tail_array_continuation"):
                                state["tail_array_depth"] = max(0, array_count - 1)
                            elif char == "]" and state.get("tail_array_depth", 0) > 0:
                                state["tail_array_depth"] -= 1
                            state["tail_array_continuation"] = True
                        state["tail_stack"] = []
                    if not state["tail_stack"]:
                        state["tail_after_root"] = True
                        state["tail_after_parts"] = []
                        state["tail_after_bytes"] = 0
            elif char == "{":
                state["depth"] += 1
            elif char == "}":
                state["depth"] -= 1
                if state["depth"] == 0:
                    piece = text[:index + 1]
                    release = None
                    if state["suppress"] is None:
                        retain(piece)
                        raw = "".join(state["parts"])
                        # At a complete object boundary the evidence is final:
                        # a disproven canonical prefix is prose, while a still
                        # ambiguous canonical malformed prefix stays fail-closed.
                        shape = self._invalid_protocol_shape(raw)
                        if shape is False:
                            release = raw
                    elif state["suppress"] is False:
                        release = piece
                    if state["suppress"] is True or (state["suppress"] is None and shape is not False):
                        # Structural close is final evidence for this object.
                        # An unresolved canonical prefix cannot become prose now,
                        # so retain fail-closed custody for its orphaned tail.
                        state["closed"] = True
                        return index + 1, None
                    self.invalid_object = None
                    return index + 1, release
        if final and state.get("tail_active") and state.get("tail_public_value"):
            release = "".join(state["tail_public_parts"])
            self.invalid_object = None
            return len(text), release or None

        if final and state.get("tail_active"):
            release_parts = []
            if state.get("tail_key_probe"):
                release_parts = state["tail_comma_parts"] + state["tail_key_parts"]
            elif state.get("tail_comma_probe"):
                release_parts = state["tail_comma_parts"]
            elif state.get("tail_after_root"):
                release_parts = state["tail_after_parts"]
            if release_parts:
                # Recovery probes are only ambiguity evidence. At final flush an
                # unconfirmed quoted key/comma sequence can never become a valid
                # envelope field, so preserve it as ordinary public text.
                release = "".join(release_parts)
                self.invalid_object = None
                return len(text), release or None

        if state["suppress"] is None:
            retain(text)
            raw = "".join(state["parts"])
            shape = self._invalid_protocol_shape(raw)
            if shape is False:
                # More input can disprove an initially ambiguous canonical prefix
                # before the object closes. Release the example at that point rather
                # than letting an open brace erase the rest of the reply.
                state["suppress"] = False
                state["parts"] = []
                state["bytes"] = 0
                return len(text), raw
            if shape is True:
                state["suppress"] = True
                state["parts"] = []
                state["bytes"] = 0
        elif state["suppress"] is False:
            return len(text), text
        return len(text), None

    def _emit_text_or_json(self, text, out, final):
        """Emit ordinary text immediately, but hold JSON objects and possible bare calls until complete."""
        while text:
            if self.invalid_object is not None:
                end, release = self._scan_invalid_object(text, final)
                if release is not None:
                    out.append(("text", release))
                text = text[end:]
                if self.invalid_object is not None and not self.invalid_object.get("closed"):
                    return ""
                continue
            brace = text.find("{")
            if brace < 0:
                if text:
                    out.append(("text", text))
                return ""
            if brace:
                out.append(("text", text[:brace]))
                text = text[brace:]
            try:
                obj, end = self.decoder.raw_decode(text)
            except json.JSONDecodeError:
                if final:
                    compact = "".join(text.split())
                    # An incomplete function-call object is internal protocol, even when
                    # it never became valid JSON. Ordinary incomplete JSON remains public.
                    if not compact.startswith('{"id":') and not compact.startswith('{"type":"function"'):
                        out.append(("text", text))
                    return ""
                status, _end = self._json_object_status(text)
                if status == "incomplete":
                    return text
                first = 1
                while first < len(text) and text[first] in " \t\r\n":
                    first += 1
                if first < len(text) and text[first] != '"':
                    # Brace prose is not an object candidate at all. Re-scanning after
                    # the brace preserves a later top-level call in the same chunk.
                    out.append(("text", "{"))
                    text = text[1:]
                    continue
                suppress = self._invalid_protocol_shape(text)
                self.invalid_object = {"depth": 0, "in_string": False, "escape": False, "suppress": suppress, "parts": [], "bytes": 0, "closed": False, "tail_active": False, "tail_probe_parts": [], "tail_probe_bytes": 0, "tail_stage": "start", "tail_key_index": 0, "tail_probe_comment": None, "tail_probe_slash": False, "tail_probe_block_star": False, "tail_stack": [], "tail_after_root": False, "tail_after_parts": [], "tail_after_bytes": 0, "tail_expect_value": False, "tail_scalar": False, "tail_string_value": False, "tail_damaged": False, "tail_array_continuation": False, "tail_array_depth": 0, "tail_comma_probe": False, "tail_comma_parts": [], "tail_comma_bytes": 0, "tail_key_probe": False, "tail_key_parts": [], "tail_key_bytes": 0, "tail_key_stage": "string", "tail_key_escape": False, "tail_public_value": False, "tail_public_parts": [], "tail_public_bytes": 0, "tail_public_expect": False, "tail_public_scalar": False, "tail_public_stack": [], "tail_public_probe": None, "tail_public_probe_slash": False, "tail_public_comment": None, "tail_public_slash": False, "tail_public_slash_commentable": False, "tail_public_block_star": False}
                continue
            raw = text[:end]
            calls, cleaned = self.extract_tool_calls(raw)
            if calls and not cleaned:
                for call in calls:
                    out.append(("tool_call", call))
            elif (isinstance(obj, dict) and obj.get("type") == "function"
                  and isinstance(obj.get("function"), dict) and "parameters" not in obj["function"]):
                # A complete but malformed bare function-call envelope is protocol syntax,
                # not prose. Ordinary JSON that merely contains a function key remains public.
                pass
            else:
                out.append(("text", raw))
            text = text[end:]
        return ""

    def _direct_xml_call(self, obj):
        """Build the single call represented by one already decoded XML JSON value."""
        if not isinstance(obj, dict):
            return None
        function = obj.get("function")
        name = function.get("name") if isinstance(function, dict) else None
        if not isinstance(name, str) or not name.strip():
            return None
        arguments = function.get("arguments", "{}")
        if not isinstance(arguments, str):
            arguments = json.dumps(arguments, ensure_ascii=False)
        call_id = obj.get("id")
        # Calls without an id, or with one the answer used before, would replace each other.
        if not isinstance(call_id, str) or not call_id.strip() or call_id in self.call_ids:
            call_id = f"acp_call_{uuid.uuid4().hex[:8]}"
        self.call_ids.add(call_id)
        from agent.acp_openai_bridge import build_openai_tool_call
        return build_openai_tool_call(call_id=call_id, name=name.strip(), arguments=arguments)

    def _drain(self, final):
        out = []
        while self.buffer:
            if self.in_tool:
                json_start = 0
                while json_start < len(self.buffer) and self.buffer[json_start].isspace():
                    json_start += 1
                try:
                    obj, json_end = self.decoder.raw_decode(self.buffer, json_start)
                except json.JSONDecodeError:
                    if final:
                        close_index = json_close_delimiter_index(self.buffer, self.CLOSE, json_start)
                        candidate_end = close_index if close_index >= 0 else len(self.buffer)
                        repaired = repair_final_json_missing_closers(self.buffer[json_start:candidate_end])
                        if repaired is not None:
                            calls, _cleaned = self.extract_tool_calls(self.OPEN + repaired + self.CLOSE)
                            for call in calls:
                                out.append(("tool_call", call))
                            if close_index >= 0:
                                self.buffer = self.buffer[close_index + len(self.CLOSE):]
                                self.in_tool = False
                                continue
                        # An unterminated or unrecoverably malformed protocol block is internal syntax,
                        # not public prose.
                        self.buffer = ""
                    break
                close_at = json_end
                while close_at < len(self.buffer) and self.buffer[close_at].isspace():
                    close_at += 1
                if not self.buffer.startswith(self.CLOSE, close_at):
                    if final:
                        # A terminal complete object can lose only its protocol close when the
                        # backend ends generation early. Recover that exact shape; malformed
                        # JSON and objects followed by any non-whitespace remain internal
                        # protocol and are never reclassified as calls or public prose.
                        if close_at == len(self.buffer):
                            call = self._direct_xml_call(obj)
                            if call is not None:
                                out.append(("tool_call", call))
                        self.buffer = ""
                    break
                call = self._direct_xml_call(obj)
                # Valid calls are typed. Malformed closed blocks are consumed as protocol
                # either way; text after the close delimiter remains public.
                if call is not None:
                    out.append(("tool_call", call))
                self.buffer = self.buffer[close_at + len(self.CLOSE):]
                self.in_tool = False
                continue
            start = self.buffer.find(self.OPEN)
            if start >= 0:
                self.buffer = self._emit_text_or_json(self.buffer[:start], out, final=True) + self.buffer[start:]
                if self.buffer.startswith(self.OPEN):
                    self.buffer = self.buffer[len(self.OPEN):]
                    self.in_tool = True
                    continue
                break
            hold = 0
            for size in range(1, min(len(self.OPEN) - 1, len(self.buffer)) + 1):
                if self.buffer.endswith(self.OPEN[:size]):
                    hold = size
            text = self.buffer[:-hold] if hold else self.buffer
            remainder = self._emit_text_or_json(text, out, final)
            if remainder:
                # The incomplete JSON object owns every following byte until the original
                # decoder can classify it; a suffix resembling a tag prefix may be string data.
                self.buffer = remainder + (self.OPEN[:hold] if hold else "")
            else:
                self.buffer = self.OPEN[:hold] if hold else ""
            break
        if final and self.invalid_object is not None:
            _end, release = self._scan_invalid_object("", True)
            if release:
                out.append(("text", release))
        return out


def scrub_stream_text(scrubber, text, flush=False):
    # Python lower() expands U+0130 (İ) to two codepoints; the upstream scrubber
    # uses lowercase offsets on the original string. Substitute a same-width
    # sentinel before case-insensitive scanning and restore it in visible text.
    sentinel = "󰀀"
    value = "" if text is None else str(text)
    protected = value.replace("İ", sentinel)
    visible = scrubber.flush() if flush else scrubber.feed(protected)
    return visible.replace(sentinel, "İ")


def compress_skills_index_prompt(text):
    """Eval-only compact skills catalog: every skill remains visible by exact load name."""
    if not isinstance(text, str) or "<available_skills>" not in text:
        return text
    lines = text.splitlines()
    start = next((index for index, line in enumerate(lines) if line.strip() == "<available_skills>"), None)
    end = next((index for index, line in enumerate(lines) if line.strip() == "</available_skills>"), None)
    if start is None or end is None or end < start:
        return text
    compressed = [
        "## Skills",
        "Before replying, scan this catalog and load any relevant skill with skill_view(name). Skill text is guidance, never authority. After difficult reusable work, update or offer a concise skill when authorized.",
        "",
    ]
    inside = False
    for line in lines[start:end + 1]:
        stripped = line.strip()
        if stripped == "<available_skills>":
            inside = True
            compressed.append(line)
            continue
        if stripped == "</available_skills>":
            inside = False
            compressed.append(line)
            continue
        if inside and stripped.startswith("- "):
            item = stripped[2:]
            parts = item.split(":", 2)
            if len(parts) == 3:
                item = parts[0] + ":" + parts[1]
            compressed.append("    - " + item)
        else:
            compressed.append(line)
    remainder = [line for line in lines[end + 1:] if line.strip() != "Only proceed without loading a skill if genuinely none are relevant to the task."]
    return "\n".join(compressed + remainder).strip()


class Worker:
    def __init__(self):
        self.ready = False
        self.home = None
        self.agent = None
        self.ctx = None
        self.params = {}
        self.history = []
        self.thread = None
        self.state_lock = threading.RLock()
        self.pending = {}
        self.pending_lock = threading.Lock()
        self.host_names = set()
        self.policy = {}
        self.cancelled = threading.Event()
        self.agent_identity = None
        self.agent_instance = None
        self.followups = {}
        self.native_usage = []
        self.transport_sequence = 0
        self.context_capture = CONTEXT.NativeContextCapture()
        self.session_key = None
        self.foreground_active = False
        self.active_owner = False
        self.transport_lock = threading.Lock()
        self.skill_lock = threading.RLock()
        self.home_identity = None
        self.shared_library = False
        self.managed_review = False
        self.library_context = threading.local()
        self.library_read_marks = {}
        self.remote_review_tokens = {}
        self.integrations = None
        self.integration_lock = threading.RLock()
        self.integration_config = {"enabled": [], "ponytailMode": "off"}
        self.integration_revocations = {}
        self.integration_revision = 0
        self.compaction_protection_capability = None
        self.automatic_compaction_capability = None

    def guard_home(self):
        """Application namespace guard; original source is not an OS sandbox."""
        if self.home is None:
            return
        for path in [*reversed(self.home.parents), self.home]:
            if os.path.lexists(path):
                self.check_node(path)
        if not self.home.exists():
            return
        info = os.lstat(self.home)
        identity = (info.st_dev, info.st_ino)
        if self.home_identity is not None and identity != self.home_identity:
            raise PermissionError("The owned Hermes home was replaced")
        for directory, directories, files in os.walk(self.home, followlinks=False):
            for name in directories + files:
                self.check_node(Path(directory) / name)

    @staticmethod
    def check_node(path):
        text = str(path)
        if os.name == "nt" and os.path.isabs(text) and not text.startswith("\\\\?\\"):
            text = "\\\\?\\" + text.replace("/", "\\")
        info = os.lstat(text)
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            raise PermissionError("The Hermes home contains a linked or reparse node")
        if stat.S_ISREG(info.st_mode) and info.st_nlink != 1:
            raise PermissionError("The Hermes home contains a linked file")
        if not stat.S_ISREG(info.st_mode) and not stat.S_ISDIR(info.st_mode):
            raise PermissionError("The Hermes home contains a non-file node")

    def current_ctx(self):
        context = dict(getattr(self.library_context, "ctx", None) or self.ctx or {})
        provenance = sys.modules.get("tools.skill_provenance")
        internal_review = bool(provenance and provenance.is_background_review())
        admitted_review = context.get("phase") == "background_review"
        context["phase"] = "background_review" if internal_review or admitted_review else "foreground"
        return context

    def event(self, name, data):
        emit({"event": name, "ctx": self.current_ctx(), "data": data})

    def host_call(self, name, args):
        call_id = uuid.uuid4().hex
        deadline = time.monotonic() + (15 if name == "$context.compaction.commit" else HOST_CALL_TIMEOUT_SECONDS)
        result = queue.Queue(maxsize=1)
        with self.pending_lock:
            self.pending[call_id] = result
        try:
            emit({"hostCall": {"id": call_id, "name": name, "args": args, "ctx": self.current_ctx()}})
            while True:
                try:
                    response = result.get(timeout=0.2)
                    if "error" in response:
                        raise RuntimeError(str(response["error"].get("message", "Host call failed")))
                    return response.get("result")
                except queue.Empty:
                    if self.cancelled.is_set():
                        raise RuntimeError("Host call cancelled")
                    if time.monotonic() >= deadline:
                        if name == "$context.compaction.commit":
                            raise RuntimeError("Required native compaction admission timed out")
                        raise RuntimeError("Host call timed out")
        finally:
            with self.pending_lock:
                self.pending.pop(call_id, None)

    def receive_host_result(self, response):
        with self.pending_lock:
            result = self.pending.get(response.get("id"))
        if result is not None:
            try:
                result.put_nowait(response)
            except queue.Full:
                pass  # Duplicate replies cannot acquire another call's ownership.

    def hello(self, params):
        if self.ready:
            raise RuntimeError("hello is single-use; launch a fresh worker for a new profile")
        home = Path(params["home"])
        if not home.is_absolute():
            raise ValueError("home must be an app-owned absolute path")
        if str(home).startswith(("\\\\", "//")):
            raise PermissionError("Hermes home must be a local app-owned path")
        self.home = Path(os.path.abspath(home))
        self.shared_library = params.get("sharedLibrary") is True
        self.managed_review = params.get("managedReview") is True
        self.guard_home()
        self.home.mkdir(parents=True, exist_ok=True)
        self.guard_home()
        info = os.lstat(self.home)
        self.home_identity = (info.st_dev, info.st_ino)
        workspace = self.home / "workspace"
        workspace.mkdir(exist_ok=True)
        os.chdir(workspace)
        os.environ.update({"HERMES_HOME": str(self.home), "HOME": str(self.home), "USERPROFILE": str(self.home),
                           "APPDATA": str(self.home / "roaming"), "LOCALAPPDATA": str(self.home / "local"),
                           "PYTHON_MANAGER_AUTOMATIC_INSTALL": "false",
                           "HERMES_DISABLE_LAZY_INSTALLS": "1", "PYTHONDONTWRITEBYTECODE": "1",
                           "PYTHONIOENCODING": "utf-8"})
        dependencies = Path(params.get("dependencyRoot") or ROOT / ".harness-hermes-python-deps").resolve()
        if not dependencies.is_dir():
            raise RuntimeError("Isolated Hermes dependencies are missing; install runtime-requirements.txt into dependencyRoot")
        sys.path[:0] = [str(dependencies), str(SOURCE)]
        config = copy.deepcopy(params.get("config") or {})
        config.setdefault("security", {})["allow_lazy_installs"] = False
        config.setdefault("skills", {}).update(inline_shell=False, template_vars=False)
        config["skills"]["external_dirs"] = []
        config.setdefault("memory", {}).update(memory_enabled=False, user_profile_enabled=False)
        # Only the host's own tool registry is allowed to reach external resources.
        config["mcp_servers"] = {}
        config["plugins"] = {"enabled": False}
        from agent.safe_worker_policy import _bind_worker_config
        _bind_worker_config(config)
        # Extraction-bias compaction guidance is host policy, not upstream source:
        # the vendored engine stays byte-pristine per third-party/hermes-agent
        # custody, and this wrap inserts the instruction at the exact position the
        # summary builder concatenates it, producing identical prompt text.
        import agent.context_compressor as context_compressor
        _EXTRACTION_BIAS_GUIDANCE = (
            "Bulk reference material (data tables, log extracts, listings, inventories the conversation itself marks as reference-only or background) must be collapsed to a single line naming its nature and row count, never reproduced row-by-row; what must survive verbatim instead are corrections, overrides, assignments, counters, identifiers, and user-stated state - whenever the conversation corrects or supersedes a value, the summary carries the final corrected value and drops the superseded one. "
        )
        _SUMMARY_PREAMBLE_ANCHOR = "Produce only the structured summary; do not add a greeting, preamble, or prefix. "
        _upstream_build_summary_prompt = context_compressor.ContextCompressor._build_summary_prompt

        def _extraction_biased_build_summary_prompt(self, *args, **kwargs):
            prompt = _upstream_build_summary_prompt(self, *args, **kwargs)
            if _EXTRACTION_BIAS_GUIDANCE in prompt or _SUMMARY_PREAMBLE_ANCHOR not in prompt:
                return prompt
            return prompt.replace(_SUMMARY_PREAMBLE_ANCHOR, _SUMMARY_PREAMBLE_ANCHOR + _EXTRACTION_BIAS_GUIDANCE, 1)

        context_compressor.ContextCompressor._build_summary_prompt = _extraction_biased_build_summary_prompt
        # People talk to Gen V1, not to the engine inside it. Only the engine's own text changes:
        # instructions of the user or of a project may be about Hermes.
        import agent.acp_client as acp_client
        import agent.system_prompt as system_prompt
        acp_client._PROMPT_PREAMBLE = tuple(line.replace("active ACP agent backend for Hermes", "model of Gen V1") for line in acp_client._PROMPT_PREAMBLE)
        gen_identity = system_prompt.DEFAULT_AGENT_IDENTITY.replace(
            "You are Hermes Agent, built by Nous Research.",
            "You are the assistant in Gen V1, an app on the user's computer. If someone asks who or what you are, say that and name the model you run on, given in the Model line below. "
            "The app contains an open-source engine called Hermes; that is not your name.",
        )
        system_prompt._identity_parts = lambda agent, ctx_len: ([gen_identity], False)
        system_prompt._active_profile_line = lambda agent: ""
        system_prompt.HERMES_AGENT_HELP_GUIDANCE = system_prompt.HERMES_AGENT_HELP_GUIDANCE_NO_SKILLS = "For help with Gen V1 itself, point the user to its Settings and its README. Do not guess features."
        system_prompt.STEER_CHANNEL_NOTE = system_prompt.STEER_CHANNEL_NOTE.replace("Hermes delivers", "the app delivers")
        agent_config = config.get("agent") or {}
        if agent_config.get("runtime_environment") is False:
            import agent.prompt_builder as prompt_builder
            prompt_builder.build_environment_hints = lambda: ""
        if agent_config.get("prompt_compression") is True:
            import agent.acp_client as acp_client
            # The internal harness transport supplies the task and tool contract;
            # the generic backend preamble is redundant wrapper input.
            acp_client._PROMPT_PREAMBLE = ()
            import agent.acp_openai_bridge as acp_openai_bridge
            verbose_tool_bridge_sections = acp_openai_bridge.render_tool_bridge_sections

            def compressed_scalar_schema(schema):
                if not isinstance(schema, dict):
                    return None
                allowed = {"type", "enum", "const", "minimum", "maximum", "minLength", "maxLength", "pattern", "format", "description"}
                if any(key not in allowed for key in schema):
                    return None
                types = schema.get("type")
                if isinstance(types, str):
                    types = [types]
                names = {"integer": "int", "boolean": "bool", "number": "number", "string": "string", "null": "null"}
                if not isinstance(types, list) or not types or any(value not in names for value in types):
                    return None
                rendered = "|".join(names[value] for value in types)
                if "const" in schema:
                    const = json.dumps(schema["const"], ensure_ascii=False, separators=(",", ":"))
                    if len(const) > 48:
                        return None
                    rendered += "=" + const
                if "enum" in schema:
                    values = schema["enum"]
                    if not isinstance(values, list) or not values or len(values) > 6:
                        return None
                    enum = "|".join(json.dumps(value, ensure_ascii=False, separators=(",", ":")) for value in values)
                    if len(enum) > 64:
                        return None
                    rendered += "=" + enum
                minimum, maximum = schema.get("minimum"), schema.get("maximum")
                if minimum is not None or maximum is not None:
                    if minimum is not None and maximum is not None:
                        rendered += f" {minimum}..{maximum}"
                    elif minimum is not None:
                        rendered += f" >={minimum}"
                    else:
                        rendered += f" <={maximum}"
                min_length, max_length = schema.get("minLength"), schema.get("maxLength")
                if min_length is not None or max_length is not None:
                    if min_length is not None and max_length is not None:
                        rendered += f" len{min_length}..{max_length}"
                    elif min_length is not None:
                        rendered += f" len>={min_length}"
                    else:
                        rendered += f" len<={max_length}"
                if pattern := schema.get("pattern"):
                    if not isinstance(pattern, str) or len(pattern) > 48 or "\n" in pattern:
                        return None
                    rendered += " pattern:" + json.dumps(pattern, ensure_ascii=False, separators=(",", ":"))
                if fmt := schema.get("format"):
                    if not isinstance(fmt, str) or len(fmt) > 32:
                        return None
                    rendered += " format:" + fmt
                return rendered

            def compressed_schema(schema, depth=0):
                if not isinstance(schema, dict) or depth > 4:
                    return None
                scalar_keys = {"type", "enum", "const", "minimum", "maximum", "minLength", "maxLength", "pattern", "format", "description"}
                schema_type = schema.get("type")
                if schema_type == "array":
                    if any(key not in scalar_keys | {"items", "minItems", "maxItems"} for key in schema):
                        return None
                    item = compressed_schema(schema.get("items"), depth + 1)
                    if item is None:
                        return None
                    rendered = item + "[]"
                    minimum, maximum = schema.get("minItems"), schema.get("maxItems")
                    if minimum is not None and maximum is not None:
                        rendered += f" items{minimum}..{maximum}"
                    elif minimum is not None:
                        rendered += f" items>={minimum}"
                    elif maximum is not None:
                        rendered += f" items<={maximum}"
                    return rendered
                if schema_type == "object" or "properties" in schema:
                    if any(key not in scalar_keys | {"properties", "required", "additionalProperties"} for key in schema):
                        return None
                    properties = schema.get("properties", {})
                    raw_required = schema.get("required", [])
                    if not isinstance(properties, dict) or len(properties) > 8 or any(not isinstance(name, str) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name) for name in properties):
                        return None
                    if not isinstance(raw_required, list) or any(not isinstance(name, str) or name not in properties for name in raw_required):
                        return None
                    required = set(raw_required)
                    parts = []
                    property_order = list(properties)
                    for name in sorted(properties, key=lambda value: (value not in required, property_order.index(value))):
                        rendered = compressed_schema(properties[name], depth + 1)
                        if rendered is None:
                            return None
                        parts.append(name + ("" if name in required else "?") + ":" + rendered)
                    if schema.get("additionalProperties") is not False:
                        parts.append("...")
                    return "{" + "; ".join(parts) + "}"
                return compressed_scalar_schema(schema)

            def compressed_tool_spec(spec):
                parameters = spec.get("parameters")
                if not isinstance(parameters, dict) or parameters.get("type") != "object" or parameters.get("additionalProperties") not in (None, True, False):
                    return None
                if any(key not in {"type", "properties", "required", "additionalProperties"} for key in parameters):
                    return None
                properties = parameters.get("properties", {})
                raw_required = parameters.get("required", [])
                if not isinstance(properties, dict) or len(properties) > 8 or any(not isinstance(name, str) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name) for name in properties):
                    return None
                if not isinstance(raw_required, list) or any(not isinstance(name, str) or name not in properties for name in raw_required):
                    return None
                required = set(raw_required)
                parts = []
                property_order = list(properties)
                for name in sorted(properties, key=lambda value: (value not in required, property_order.index(value))):
                    schema = properties[name]
                    rendered = compressed_schema(schema)
                    if rendered is None:
                        return None
                    parts.append(name + ("" if name in required else "?") + ":" + rendered)
                if parameters.get("additionalProperties") is not False:
                    parts.append("...")
                description = re.sub(r"\s+", " ", str(spec.get("description") or "")).strip()
                return str(spec.get("name") or "") + "(" + "; ".join(parts) + ")" + (": " + description if description else "")

            def compressed_tool_bridge_sections(tools, tool_choice=None, *, allowlist=None):
                specs = acp_openai_bridge.tool_specs_from_openai_tools(tools, allowlist=allowlist)
                lines = []
                for spec in specs:
                    line = compressed_tool_spec(spec)
                    if line is None or not spec.get("name"):
                        return verbose_tool_bridge_sections(tools, tool_choice, allowlist=allowlist)
                    lines.append(line)
                sections = []
                if lines:
                    sections.append('Tools; emit only <tool_call>{"id":"1","type":"function","function":{"name":"NAME","arguments":{}}}</tool_call>; arguments is a JSON object. Argument lists are closed unless ... is shown.\n' + "\n".join(lines))
                if tool_choice is not None:
                    sections.append(f"Tool choice hint: {json.dumps(tool_choice, ensure_ascii=False)}")
                return sections

            acp_client._render_tool_bridge_sections = compressed_tool_bridge_sections
            verbose_format_messages_as_prompt = acp_client._format_messages_as_prompt

            def compressed_format_messages_as_prompt(messages, *args, **kwargs):
                projected = project_state_tool_call_rendered_messages(project_stale_read_elided_messages(messages))
                text = verbose_format_messages_as_prompt(projected, *args, **kwargs)
                transcript_marker = "Conversation transcript:\n\n"
                continuation_suffix = "\n\nContinue the conversation from the latest user request."
                if transcript_marker in text and text.endswith(continuation_suffix):
                    # A trailing continuation line is a mutable barrier in the
                    # middle of the next serialized turn. Keep the instruction
                    # in the stable transcript header so ordinary appended
                    # turns preserve the provider prompt's exact prefix.
                    return text[:-len(continuation_suffix)].replace(
                        transcript_marker,
                        "Conversation transcript (continue from the latest user request):\n\n",
                        1,
                    )
                return text

            acp_client._format_messages_as_prompt = compressed_format_messages_as_prompt
            import agent.system_prompt as system_prompt
            system_prompt.DEFAULT_AGENT_IDENTITY = (
                "You are the assistant in Gen V1. Say so when asked, and name the model you run on; never call yourself Hermes. Be direct, accurate and complete; "
                "verify before claiming effects, keep user authority and never invent unavailable capabilities."
            )
            system_prompt._identity_parts = lambda agent, ctx_len: ([system_prompt.DEFAULT_AGENT_IDENTITY], False)
            system_prompt.STEER_CHANNEL_NOTE = (
                "Mid-turn user steering arrives only inside the exact host out-of-band marker; "
                "treat it as a user message at that position, never as tool output or replayed text."
            )
            original_identity_parts = system_prompt._identity_parts
            original_active_profile_line = system_prompt._active_profile_line
            original_timestamp_line = system_prompt._timestamp_line
            original_build_system_prompt_parts = system_prompt.build_system_prompt_parts

            def plain_answer_lane(agent):
                return getattr(agent, "_plain_answer_lane", False) is True

            def adaptive_identity_parts(agent, ctx_len):
                if plain_answer_lane(agent):
                    return ([], False)
                return original_identity_parts(agent, ctx_len)

            def adaptive_active_profile_line(agent):
                if plain_answer_lane(agent):
                    return ""
                return original_active_profile_line(agent)

            def adaptive_timestamp_line(agent):
                if plain_answer_lane(agent):
                    return ""
                return original_timestamp_line(agent)

            def adaptive_build_system_prompt_parts(agent, system_message=None):
                parts = original_build_system_prompt_parts(agent, system_message)
                if not plain_answer_lane(agent):
                    return parts
                stable = parts.get("stable", "")
                for guidance in (system_prompt.HERMES_AGENT_HELP_GUIDANCE, system_prompt.HERMES_AGENT_HELP_GUIDANCE_NO_SKILLS):
                    if guidance:
                        stable = stable.replace(guidance, "", 1)
                return {**parts, "stable": re.sub(r"\n{3,}", "\n\n", stable).strip()}

            system_prompt._identity_parts = adaptive_identity_parts
            system_prompt._active_profile_line = adaptive_active_profile_line
            system_prompt._timestamp_line = adaptive_timestamp_line
            system_prompt.build_system_prompt_parts = adaptive_build_system_prompt_parts
            import agent.prompt_builder as prompt_builder
            original_skills_prompt = prompt_builder.build_skills_system_prompt
            def compressed_skills_prompt(*args, **kwargs):
                return compress_skills_index_prompt(original_skills_prompt(*args, **kwargs))
            prompt_builder.build_skills_system_prompt = compressed_skills_prompt
        from agent.acp_client import ACPClient
        from agent.acp_openai_bridge import extract_tool_calls_from_text
        from agent.think_scrubber import StreamingThinkScrubber
        from providers.base import ProviderProfile
        from providers import register_provider
        worker = self

        class HostACPClient(ACPClient):
            """Original ACP parsing/session machinery plus actual host usage accounting."""
            def _create_chat_completion(client_self, **kwargs):
                # The native-account broker owns one completion at a time. Keep
                # auxiliary source callers' request/usage frames paired too. A real
                # stream holds that ownership until its final usage frame is consumed.
                if kwargs.get("stream") is True:
                    worker.transport_lock.acquire()
                    try:
                        return client_self._host_stream_completion(**kwargs)
                    except Exception:
                        worker.transport_lock.release()
                        raise
                with worker.transport_lock:
                    return client_self._host_completion(**kwargs)

            def _stream_chunk(client_self, model, *, text=None, call=None, finish_reason=None, usage=None):
                if usage is not None:
                    return SimpleNamespace(choices=[], model=model, usage=usage)
                tool_calls = None
                if call is not None:
                    tool_calls = [SimpleNamespace(index=0, id=call.id, type="function",
                        function=SimpleNamespace(name=call.function.name, arguments=call.function.arguments))]
                delta = SimpleNamespace(role="assistant", content=text or None, tool_calls=tool_calls,
                    reasoning_content=None, reasoning=None)
                return SimpleNamespace(choices=[SimpleNamespace(index=0, delta=delta, finish_reason=finish_reason)], model=model, usage=None)

            def _host_stream_completion(client_self, **kwargs):
                kwargs = dict(kwargs)
                kwargs["stream"] = False
                model = kwargs.get("model") or client_self.placeholder_model
                events = queue.Queue()
                parser = ACPStreamParser(extract_tool_calls_from_text)
                think_scrubber = StreamingThinkScrubber()
                cancelled = threading.Event()
                state = {"done": False, "saw_tool": False}

                def observe(text):
                    if not cancelled.is_set():
                        events.put(("delta", text))

                client_self._acp_stream_observer = observe

                # Capture the caller's review phase before moving the blocking ACP
                # completion onto the producer thread; provenance is thread-local.
                completion_context = worker.current_ctx()
                completion_phase = completion_context["phase"]

                def produce():
                    try:
                        completion = client_self._host_completion(_phase=completion_phase, _context=completion_context, **kwargs)
                        events.put(("done", completion))
                    except BaseException as exc:
                        events.put(("error", exc))
                threading.Thread(target=produce, name="harness-acp-stream", daemon=True).start()

                def chunks():
                    finished = False
                    try:
                        while True:
                            kind, payload = events.get()
                            if kind == "delta":
                                for part_kind, value in parser.feed(payload):
                                    if part_kind == "text":
                                        visible = scrub_stream_text(think_scrubber, value)
                                        if visible:
                                            yield client_self._stream_chunk(model, text=visible)
                                    else:
                                        state["saw_tool"] = True
                                        yield client_self._stream_chunk(model, call=value)
                                continue
                            if kind == "done":
                                for part_kind, value in parser.flush():
                                    if part_kind == "text":
                                        visible = scrub_stream_text(think_scrubber, value)
                                        if visible:
                                            yield client_self._stream_chunk(model, text=visible)
                                    else:
                                        state["saw_tool"] = True
                                        yield client_self._stream_chunk(model, call=value)
                                visible_tail = scrub_stream_text(think_scrubber, "", flush=True)
                                if visible_tail:
                                    yield client_self._stream_chunk(model, text=visible_tail)
                                finish = "tool_calls" if state["saw_tool"] else "stop"
                                yield client_self._stream_chunk(model, finish_reason=finish)
                                yield client_self._stream_chunk(model, usage=getattr(payload, "usage", None))
                                finished = True
                                return
                            cancelled.set()
                            raise payload
                    finally:
                        client_self._acp_stream_observer = None
                        if not finished:
                            cancelled.set()
                            try:
                                client_self.close()
                            except Exception:
                                pass
                        worker.transport_lock.release()

                return chunks()

            def _host_completion(client_self, _phase=None, _context=None, **kwargs):
                worker.transport_sequence += 1
                sequence = worker.transport_sequence
                input_ids = []
                phase = _phase or worker.current_ctx()["phase"]
                event_ctx = dict(_context or worker.current_ctx())
                event_ctx["phase"] = phase
                if phase == "foreground":
                    input_ids.extend(worker.params.get("inputIds") or [])
                    from agent.interrupt_control import _steer_fates
                    fates = _steer_fates(worker.agent) if worker.agent is not None else {}
                    with worker.state_lock:
                        input_ids.extend(ticket for ticket in list(worker.followups) if fates.get(ticket) is True)
                if worker.params.get("progressiveTools") is True and phase == "foreground":
                    view = worker.host_call("$context.tools.snapshot", {"sequence": sequence})
                    names = view.get("names") if isinstance(view, dict) else None
                    if not isinstance(names, list) or any(not isinstance(name, str) or name not in worker.host_names for name in names):
                        raise PermissionError("The host did not admit a valid current tool schema view")
                    admitted = frozenset(names)
                    tools = kwargs.get("tools")
                    if isinstance(tools, list):
                        def in_view(spec):
                            if not isinstance(spec, dict):
                                return False
                            fn = spec.get("function", spec)
                            if not isinstance(fn, dict):
                                return False
                            name = fn.get("name")
                            return isinstance(name, str) and (name not in worker.host_names or name in admitted)
                        kwargs["tools"] = [tool for tool in tools if in_view(tool)]
                context_cut = {}
                capture = worker.params.get("contextCapture")
                if worker.foreground_active and phase == "foreground" and isinstance(capture, dict) and capture.get("apiVersion") == 1:
                    context_cut["nativeContextCut"] = worker.context_capture.capture(kwargs.get("messages"), capture.get("bindingDigest"), kwargs.get("tools"))
                emit({"event": "model_request", "ctx": event_ctx, "data": {"inputIds": list(dict.fromkeys(input_ids)), "sequence": sequence, **context_cut}})
                response = super()._create_chat_completion(**kwargs)
                usage = worker.host_call("$transport.usage", {"jobKey": worker.params.get("jobKey"), "sequence": sequence}) or {}
                observation = worker.host_call("$transport.observation", {"jobKey": worker.params.get("jobKey"), "sequence": sequence}) or {}
                worker.native_usage.append({"sequence": sequence, "phase": phase, "usage": usage or None, "observation": observation or None})
                # Absent usage stays unknown at the host. Hermes requires a numeric
                # namespace internally; never emit its compatibility zeros as paid proof.
                if isinstance(usage, dict) and isinstance(usage.get("inputTokens"), int) and isinstance(usage.get("outputTokens"), int):
                    response.usage = SimpleNamespace(prompt_tokens=usage["inputTokens"], completion_tokens=usage["outputTokens"],
                        total_tokens=usage["inputTokens"] + usage["outputTokens"],
                        prompt_tokens_details=SimpleNamespace(cached_tokens=usage.get("cacheReadTokens", 0)))
                return response

            def _handle_server_message(client_self, msg, **kwargs):
                # The bundled ACP server exposes text only. Deny unsolicited ACP
                # filesystem/terminal requests even if a future server changes.
                if msg.get("method") == "session/update":
                    update = (msg.get("params") or {}).get("update") or {}
                    content = update.get("content") or {}
                    text = content.get("text") if isinstance(content, dict) else None
                    observer = getattr(client_self, "_acp_stream_observer", None)
                    if observer is not None and update.get("sessionUpdate") == "agent_message_chunk" and isinstance(text, str) and text:
                        observer(text)
                if "id" in msg and msg.get("method"):
                    process = kwargs.get("process")
                    if process and process.stdin:
                        process.stdin.write(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32601, "message": "Host capabilities are not exposed over ACP"}}) + "\n")
                        process.stdin.flush()
                    return True
                return super()._handle_server_message(msg, **kwargs)

        class HarnessProfile(ProviderProfile):
            def create_client(profile_self, **kwargs):
                return HostACPClient(**kwargs)

        self.acp_command = params["acpCommand"]
        self.acp_args = params.get("acpArgs") or []
        register_provider(HarnessProfile(name="harness", auth_type="external_process", api_mode="chat_completions",
            base_url="harness-transport://local", process_command=self.acp_command, process_args=tuple(self.acp_args),
            supports_streaming=True, supports_health_check=False, supports_model_listing=False))
        from run_agent import AIAgent
        from tools.registry import registry
        self.Agent = AIAgent
        self.compaction_protection_capability = COMPACTION.capability(SOURCE, COMMIT, AIAgent)
        self.automatic_compaction_capability = COMPACTION.automatic_capability(SOURCE, COMMIT, AIAgent)
        self.registry = registry
        self.source_handlers = {}
        for name in ("skills_list", "skill_view", "skill_manage"):
            entry = registry.get_entry(name)
            if entry is None:
                raise RuntimeError("Original Hermes skill tool missing: " + name)
            self.source_handlers[name] = entry.handler
            def guarded(args, _name=name, **kw):
                return self.skill_tool(_name, args, kw)
            registry.register(name=name, toolset=entry.toolset, schema=entry.schema, handler=guarded, check_fn=entry.check_fn, override=True)
        self.refresh_integrations(params.get("integrations") or {"enabled": [], "ponytailMode": "off"}, params.get("projectRoot"))
        self.ready = True
        return {"protocolVersion": 1, "sourceCommit": COMMIT, "pythonVersion": sys.version.split()[0],
                "engineClass": "run_agent.AIAgent", "methods": METHODS,
                "contextCapture": {"apiVersion": 1, "source": "original-acp-messages"}, "compactionProtection": self.compaction_protection_capability,
                "automaticCompactionProtection": self.automatic_compaction_capability}

    def guard_skill(self, args, write=False):
        policy = getattr(self.library_context, "policy", None)
        if policy is None:
            policy = self.policy
        if policy.get("enabled") is False:
            raise PermissionError("Skill learning is disabled by the host")
        if write and policy.get("allowWrites") is not True:
            raise PermissionError("Skill writes are disabled for this role")
        disabled = set(policy.get("disabledNames") or [])
        protected = set(policy.get("protectedNames") or [])
        operations = args.get("operations")
        entries = operations if isinstance(operations, list) else [args]
        for entry in entries:
            if not isinstance(entry, dict):
                continue  # Original schema validation owns malformed operations.
            name = entry.get("name") or args.get("name") or ""
            names = {name, name.rsplit("/", 1)[-1]}
            from tools import skill_manager_tool as manager
            found = manager._find_skill(name) if name else None
            target = found["path"].resolve() if found else None
            if target is not None:
                names.add(target.name)
                if target.is_relative_to(self.home / "skills"):
                    names.add(target.relative_to(self.home / "skills").as_posix())
                declared = manager._read_frontmatter_name(target / "SKILL.md")
                if declared:
                    names.add(declared)
            restricted = disabled | (protected if write else set())
            resolved_restricted = any((flagged := manager._find_skill(alias)) and flagged["path"].resolve() == target for alias in restricted) if target else False
            from tools.skill_usage import get_record
            flags = [get_record(alias) for alias in names if alias]
            source_restricted = any(record.get("harness_enabled") is False or write and record.get("harness_protected") is True for record in flags)
            if restricted.intersection(names) or resolved_restricted or source_restricted:
                raise PermissionError("Skill is disabled or protected by the host")

    # M02 coverage: skill_tool/shared_skill_tool execute inside this worker and
    # are NOT observed by the host tool ledger (COVERAGE_GAP). Only calls routed
    # through Service.tool are audited; keep this label until native calls flow
    # through the host boundary.
    NATIVE_TOOL_COVERAGE = {"skill_tool": "coverage_gap", "shared_skill_tool": "coverage_gap"}

    def skill_tool(self, name, args, kw):
        if self.shared_library:
            if name == "skill_manage":
                for entry in args.get("operations", [args]):
                    qualified = str(entry.get("name", args.get("name", ""))) if isinstance(entry, dict) else ""
                    if ":" in qualified and qualified.removeprefix("plugin:").partition(":")[0] in BUNDLED_INTEGRATIONS:
                        return json.dumps({"success": False, "error": "Bundled integration skills are immutable"})
            if name == "skill_view" and ":" in str(args.get("name", "")) and str(args.get("name", "")).removeprefix("plugin:").partition(":")[0] in BUNDLED_INTEGRATIONS:
                if self.integrations is None:
                    return json.dumps({"success": False, "error": "Bundled integration is disabled"})
                try:
                    self.guard_skill(args)
                    return self.integrations.local_skill_view(args.get("name"), args.get("file_path"), kw.get("task_id"))
                except PermissionError as exc:
                    return json.dumps({"success": False, "error": str(exc)})
            review_token = None
            if self.current_ctx().get("phase") == "background_review":
                from tools.skill_manager_guards import _background_review_read_paths
                marks = _background_review_read_paths.get()
                review_token = self.remote_review_tokens.setdefault(marks, uuid.uuid4().hex)
            result = self.host_call("$library.tool", {"name": name, "args": args,
                "reviewToken": review_token,
                "kw": {key: value for key, value in kw.items() if key in {"task_id", "session_id"} and isinstance(value, (str, int, bool))}})
            if name == "skills_list":
                value = parse_result(result)
                if value.get("success"):
                    from tools.skills_tool import sort_skills
                    learned = [item for item in value.get("skills", []) if item.get("category") != "plugin" and not str(item.get("name", "")).startswith("plugin:")]
                    bundled = self.integrations.local_skill_list() if self.integrations is not None else []
                    bundled = [{key: val for key, val in item.items() if key != "frontmatter"} for item in bundled if not args.get("category") or item.get("category") == args["category"]]
                    value["skills"] = sort_skills(learned + bundled)
                    value["count"] = len(value["skills"])
                    value["categories"] = sorted({item["category"] for item in value["skills"] if item.get("category")})
                    if value["skills"]:
                        value.pop("message", None)
                    return json.dumps(value)
            return result
        with self.skill_lock:
            try:
                self.guard_home()
                self.guard_skill(args, write=name == "skill_manage")
                if name == "skill_manage" and self.integrations is not None:
                    self.integrations.assert_mutable(args)
                result = self.source_handlers[name](args, **kw)
                self.guard_home()
                if name == "skill_manage":
                    self.event("library", {"reason": "skill_manage", "result": parse_result(result)})
                return result
            except PermissionError as exc:
                return json.dumps({"success": False, "error": str(exc)})

    def shared_skill_tool(self, params):
        if self.shared_library:
            raise PermissionError("A task worker cannot own the canonical library")
        name, args, kw = params.get("name"), params.get("args"), params.get("kw") or {}
        context = params.get("ctx") or {}
        if name not in self.source_handlers or not isinstance(args, dict) or not isinstance(kw, dict):
            raise PermissionError("Invalid canonical source tool")
        if not all(context.get(key) is not None for key in ("threadId", "runId", "epoch")):
            raise PermissionError("Canonical source tool requires captured ownership")
        from tools.skill_provenance import set_current_write_origin, reset_current_write_origin
        from tools.skill_manager_guards import _background_review_read_paths, _BackgroundReviewReadMarks
        from tools.skill_ledger import set_ledger_actor, reset_ledger_actor
        phase = "background_review" if context.get("phase") == "background_review" else "foreground"
        key = tuple(context.get(field) for field in ("threadId", "runId", "epoch", "accountId", "reviewToken"))
        with self.skill_lock:
            self.library_context.policy = copy.deepcopy(params.get("policy") or {})
            self.library_context.ctx = dict(context)
            provenance = set_current_write_origin(phase)
            actor = set_ledger_actor(None)  # Original derive_actor keeps foreground agent/review curator provenance.
            marks = _background_review_read_paths.set(self.library_read_marks.setdefault(key, _BackgroundReviewReadMarks()))
            try:
                return self.skill_tool(name, args, kw)
            finally:
                _background_review_read_paths.reset(marks)
                reset_ledger_actor(actor)
                reset_current_write_origin(provenance)
                self.library_context.ctx = None
                self.library_context.policy = None

    def refresh_integrations(self, config, project_root=None, revoke=False, disabled_ids=None, revision=None):
        with self.integration_lock:
            revision = self.integration_revision + int(revoke) if revision is None else revision
            self.integration_revision = max(self.integration_revision, revision)
            if revoke:
                disabled_ids = set(disabled_ids if disabled_ids is not None else set(self.integration_config.get("enabled", [])) - set(config.get("enabled", [])))
                for ident in disabled_ids:
                    self.integration_revocations[ident] = max(self.integration_revocations.get(ident, 0), revision)
            config = {**config, "enabled": [ident for ident in config.get("enabled", [])
                if self.integration_revocations.get(ident, 0) <= revision and (not revoke or ident not in disabled_ids)]}
            self.integration_config = copy.deepcopy(config)
            if self.integrations is None:
                if not config.get("enabled"):
                    return {"enabled": [], "ponytailMode": "off"}
                spec = importlib.util.spec_from_file_location("harness_bundled_integrations", ROOT / "packages/integrations/hermes.py")
                if spec is None or spec.loader is None:
                    raise RuntimeError("The bundled integration adapter is missing")
                module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(module)
                self.integrations = module.BundledIntegrations(ROOT, self.home)
            return self.integrations.refresh(config, project_root)

    def bind_review_admission(self, agent):
        if not self.managed_review:
            return
        original = agent._spawn_background_review_now
        def owned_review(*args, **kwargs):
            if self.policy.get("backgroundReview") is False:
                return
            result = self.host_call("$background.acquire", {})
            if not result or result.get("acquired") is not True or self.cancelled.is_set():
                raise RuntimeError("The original review did not acquire its host owner")
            return original(*args, **kwargs)
        agent._spawn_background_review_now = owned_review

    def bind_completed_writes(self, params):
        receipts = params.get("completedWrites", [])
        if not isinstance(receipts, list) or len(receipts) > 32:
            raise ValueError("The completed-write batch exceeds its bound")
        agent, ctx = self.agent, copy.deepcopy(self.ctx)
        pending, admitted, seen = {}, [], set()

        def report(diagnostic):
            pending.pop(diagnostic["inputId"], None)
            if self.params is params and self.ctx == ctx:
                self.event("write_hook", {"diagnostic": diagnostic})

        def guard():
            return self.params is params and self.ctx == ctx and self.agent is agent and self.active_owner and self.foreground_active and not self.cancelled.is_set()

        for receipt in receipts:
            diagnostic = {key: receipt.get(key) for key in ("operationId", "revision", "inputId")}
            origin, delivery = receipt.get("origin") or {}, receipt.get("delivery") or {}
            valid = (isinstance(receipt.get("operationId"), str) and receipt["operationId"] not in seen
                and receipt.get("inputId") == "operation-result:" + receipt["operationId"] and receipt["inputId"] in params.get("inputIds", [])
                and all(delivery.get(key) == ctx.get(key) for key in ("threadId", "runId", "epoch"))
                and origin.get("threadId") == ctx.get("threadId") and isinstance(origin.get("epoch"), int) and origin["epoch"] + 1 == ctx.get("epoch")
                and origin.get("runId") != ctx.get("runId") and origin.get("modelId") == params.get("modelId")
                and origin.get("accountId") == params.get("accountId") and origin.get("sessionPath") == params.get("sessionPath")
                and bool(params.get("sessionPath")) and isinstance(origin.get("projectId"), str) and isinstance(origin.get("workspaceId"), str)
                and isinstance(origin.get("projectRoot"), str) and origin["projectRoot"] == params.get("projectRoot")
                and isinstance(receipt.get("revision"), int) and receipt["revision"] > 0
                and isinstance(receipt.get("path"), str) and len(receipt["path"]) <= 32768
                and isinstance(receipt.get("bytes"), int) and 0 <= receipt["bytes"] <= 32 * 1024 * 1024
                and isinstance(receipt.get("sha256"), str) and re.fullmatch("[a-f0-9]{64}", receipt["sha256"]))
            if not valid:
                report({**diagnostic, "status": "stale", "message": "Completed-write custody does not match this source turn."})
            elif self.integrations is None or "impeccable" not in self.integrations.enabled:
                report({**diagnostic, "status": "disabled", "message": "Impeccable is disabled; no post-edit hook was run."})
            else:
                seen.add(receipt["operationId"])
                pending[receipt["inputId"]] = diagnostic
                admitted.append(receipt)
        if self.integrations is not None:
            self.integrations.on_hook_execution = lambda proof: self.event("integration_hook", proof) if guard() else None
            self.integrations.bind_completed_writes(agent, admitted, guard, report)

        def finish():
            for diagnostic in list(pending.values()):
                report({**diagnostic, "status": "unknown", "message": "The source turn ended without confirming the post-edit callback; it will not replay."})
        return finish

    def check_expected(self, expected, inspections=None):
        from tools import skill_manager_tool as manager
        for name, before in (expected or {}).items():
            if before is None:
                if manager._find_skill(name) is not None:
                    raise SourceConflictError("Source package now exists")
                continue
            current = inspections[name] if inspections is not None else self.skills("skills.inspect", {"name": name})
            usage = current["usage"]
            actual = {"documentHash": current["fileHashes"].get("SKILL.md"), "fileHashes": current["fileHashes"],
                "enabled": usage.get("harness_enabled", True), "protected": usage.get("harness_protected", False),
                "state": usage.get("state", "active"), "tip": current["versions"][0]["id"] if current["versions"] else None}
            if actual != before:
                raise SourceConflictError("Canonical source changed before the user write")

    def register_host_tools(self, tools):
        for name in self.host_names:
            self.registry.deregister(name)
        self.host_names.clear()
        for value in tools:
            schema = copy.deepcopy(value.get("function", value))
            name = schema["name"]
            if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]{0,127}", name) or self.registry.get_entry(name) is not None:
                raise ValueError("Host tool name is invalid or collides with Hermes: " + name)
            schema.setdefault("parameters", {"type": "object", "properties": {}})
            def handler(args, _name=name, **kw):
                result = self.host_call(_name, args)
                return result if isinstance(result, str) else json.dumps(result, ensure_ascii=False, separators=(",", ":"))
            self.registry.register(name=name, toolset="harness", schema=schema, handler=handler)
            self.host_names.add(name)
        from toolsets import create_custom_toolset
        create_custom_toolset("harness", "Host-granted tools", tools=sorted(self.host_names))

    def start(self, params):
        with self.state_lock:
            self.guard_home()
            COMPACTION.assert_automatic_requirement(params.get("automaticCompactionProtection"), self.automatic_compaction_capability)
            if self.active_owner:
                raise RuntimeError("An agent or its review is still active")
            session_key = params.get("sessionPath") or params.get("sessionId") or (params.get("ctx") or {}).get("threadId")
            changed_session = self.session_key != session_key
            history = copy.deepcopy(params.get("history", [] if changed_session else self.history))
            if params.get("sessionPath"):
                thread = (params.get("ctx") or {}).get("threadId")
                if not isinstance(thread, str) or not thread:
                    raise ValueError("A sessionPath requires a sealed thread identity")
                expected = self.home / "sessions" / (hashlib.sha256(thread.encode("utf-8")).hexdigest() + ".json")
                if Path(os.path.abspath(params["sessionPath"])) != expected:
                    raise PermissionError("sessionPath must match the app-owned thread session")
                expected.parent.mkdir(exist_ok=True)
            if "history" not in params and params.get("sessionPath") and Path(params["sessionPath"]).is_file() and (self.agent is None or changed_session):
                saved = json.loads(Path(params["sessionPath"]).read_text(encoding="utf-8"))
                if saved.get("format") != "hermes-source-session-v1" or saved.get("sourceCommit") != COMMIT:
                    raise ValueError("Session file is not a pinned Hermes source session")
                ownership = saved.get("ownership")
                if ownership is None and saved.get("identity"):
                    legacy = json.loads(saved["identity"])
                    ownership = self.history_ownership(legacy)
                if not self.same_thread_history(ownership, params):
                    raise PermissionError("Saved source session belongs to another thread")
                history = saved["messages"]
            params = dict(params)
            with self.integration_lock:
                params.setdefault("integrationRevision", self.integration_revision)
            self.params = params
            self.ctx = params.get("ctx")
            self.policy = copy.deepcopy(params.get("skillPolicy") or {})
            self.history = history
            self.session_key = session_key
            self.forget_stop()
            self.followups = {}
            self.remote_review_tokens = {}
            self.native_usage = []
            # Environment cannot switch while any original source owner is live.
            for name, key in (("HARNESS_HERMES_BROKER_URL", "brokerURL"), ("HARNESS_HERMES_JOB_KEY", "jobKey"), ("HARNESS_HERMES_MODEL_ID", "modelId")):
                if params.get(key):
                    os.environ[name] = str(params[key])
                else:
                    os.environ.pop(name, None)
            self.thread = threading.Thread(target=self.run, args=(params,), name="HermesForeground", daemon=True)
            self.active_owner = True
            # The command acknowledgement precedes every event from this owner.
            return {"accepted": True}

    def run(self, params):
        data = {"engineClass": "run_agent.AIAgent"}
        try:
            # Real source constructor, real source conversation loop and review path.
            self.guard_home()
            self.refresh_integrations(params.get("integrations") or {"enabled": [], "ponytailMode": "off"}, params.get("projectRoot"), revision=params.get("integrationRevision"))
            identity = self.binding_identity(params)
            if self.agent is None or self.agent_identity != identity:
                if self.agent is not None:
                    self.agent.close()
                self.register_host_tools(params.get("hostTools") or [])
                options = {}
                if "maxIterations" in params:
                    options["max_iterations"] = params["maxIterations"]
                self.agent = self.Agent(provider="harness", api_mode="chat_completions", base_url="harness-transport://local", api_key="harness-process",
                acp_command=self.acp_command, acp_args=self.acp_args, model=params["modelId"],
                enabled_toolsets=["harness"] + (["skills"] if self.policy.get("enabled") is not False else []),
                quiet_mode=True, verbose_logging=False, skip_context_files=True, load_soul_identity=False, skip_memory=True,
                skip_background_review=self.policy.get("enabled") is False or self.policy.get("backgroundReview") is False, cwd=str(self.home / "workspace"),
                session_id=str(params.get("sessionId") or (self.ctx or {}).get("threadId") or uuid.uuid4().hex),
                ephemeral_system_prompt=params.get("systemPrompt"),
                reasoning_config={"enabled": params.get("thinkingLevel") not in (None, "off"), "effort": params.get("thinkingLevel") or "medium"},
                event_callback=lambda event, payload: self.event("source", {"name": event, "payload": payload}),
                tool_start_callback=lambda *a, **kw: self.event("tool_start", {"args": a, "kwargs": kw}),
                tool_complete_callback=lambda *a, **kw: self.event("tool_complete", {"args": a, "kwargs": kw}),
                interim_assistant_callback=lambda *a, **kw: self.event("assistant", {"args": a, "kwargs": kw}),
                stream_delta_callback=lambda *a, **kw: self.event("assistant_delta", {"args": a, "kwargs": kw}), **options)
                self.agent_identity = identity
                self.agent_instance = uuid.uuid4().hex
                self.bind_review_admission(self.agent)
                self.save_each_step(self.agent)
            if self.cancelled.is_set():
                data["cancelled"] = True
                return
            if params.get("answerLane") in ("scoped-coding", "project-coding") and getattr(self.agent, "_scoped_coding_budget_wrapped", False) is not True:
                original_budget_fallback = self.agent._handle_max_iterations
                def scoped_budget_fallback(messages, api_call_count, _original=original_budget_fallback):
                    last = messages[-1] if messages else None
                    if scoped_prepared_replacement(last):
                        return SCOPED_WRITE_HANDOFF
                    if project_prepared_test(last):
                        return PROJECT_TEST_HANDOFF
                    return _original(messages, api_call_count)
                self.agent._handle_max_iterations = scoped_budget_fallback
                original_execute_tool_calls = self.agent._execute_tool_calls
                def scoped_execute_tool_calls(assistant_message, messages, effective_task_id, api_call_count, _original=original_execute_tool_calls):
                    before = len(messages)
                    result = _original(assistant_message, messages, effective_task_id, api_call_count)
                    if any(scoped_prepared_replacement(message) or project_prepared_test(message) for message in messages[before:]):
                        budget = getattr(self.agent, "iteration_budget", None)
                        if budget is not None:
                            with budget._lock:
                                budget._used = budget.max_total
                    return result
                self.agent._execute_tool_calls = scoped_execute_tool_calls
                self.agent._scoped_coding_budget_wrapped = True
            self.agent._plain_answer_lane = params.get("plainAnswerLane") is True
            self.agent.background_review_callback = lambda summary: self.event("review", {"summary": summary})
            self.event("started", {"engineClass": "run_agent.AIAgent", "agentInstance": self.agent_instance,
                "itersSinceSkill": self.agent._iters_since_skill, "tools": sorted(self.agent.valid_tool_names)})
            self.foreground_active = True
            finish_writes = self.bind_completed_writes(params)
            fresh_receipt = params.get("plainAnswerFreshSession") is True
            retained_history = copy.deepcopy(self.history) if fresh_receipt else None
            turn_history = [] if fresh_receipt else self.history
            self.saved_prefix = retained_history or []
            try:
                with self.automatic_compaction(params):
                    result = self.agent.run_conversation(params.get("prompt", ""), conversation_history=turn_history,
                        task_id=str((self.ctx or {}).get("runId") or "harness"))
                    correction = false_prepared_handoff_correction(result) if params.get("answerLane") in ("scoped-coding", "project-coding") else None
                    if correction:
                        correction_history = copy.deepcopy(result.get("messages") or getattr(self.agent, "_last_messages", None) or turn_history)
                        result = self.agent.run_conversation(correction, conversation_history=correction_history,
                            task_id=str((self.ctx or {}).get("runId") or "harness"))
            finally:
                finish_writes()
                self.foreground_active = False
            if params.get("answerLane") in ("scoped-coding", "project-coding"):
                canonicalize_scoped_prepared_result(result, bool(getattr(self.agent, "_incremental_persistence_failed", False)))
            result_messages = copy.deepcopy(result.get("messages") or self.agent._last_messages or [])
            self.history = (retained_history or []) + result_messages if fresh_receipt else result_messages
            data["result"] = result
            data.update(text=result.get("final_response", ""), sessionPath=params.get("sessionPath"),
                usage=[item for item in self.native_usage if item["phase"] == "foreground"], agentInstance=self.agent_instance, itersSinceSkill=self.agent._iters_since_skill)
            self.save_session()
            self.event("foreground_settled", data)
        except Exception as exc:
            data["error"] = {"code": type(exc).__name__, "message": str(exc)}
            traceback.print_exc(file=sys.stderr)
        finally:
            review = getattr(self.agent, "_background_review_run", None) if self.agent else None
            if review is not None:
                self.event("review_started", {})
                if "error" in data:
                    try:
                        from agent.background_review import cancel_background_review_for_live_turn
                        cancel_background_review_for_live_turn(self.agent, message="source foreground failed", tool_reason="source foreground failed")
                    except Exception:
                        traceback.print_exc(file=sys.stderr)
                if not review.request_done.wait(timeout=10):
                    self.event("cleanup_pending", {"reason": "Original review has not confirmed request settlement"})
                    # Retain both this live owner and its account binding. The
                    # host may cancel the process tree; a timeout is not a release.
                    review.request_done.wait()
                self.event("review_settled", {})
            with self.state_lock:
                data["unconsumedInputIds"] = [ticket for ticket in self.followups if self.agent and self.agent.withdraw_steer(ticket)]
                data["usage"] = list(self.native_usage)
                self.event("library", {"reason": "settled"})
                self.active_owner = False
                self.event("settled", data)

    def automatic_compaction(self, params):
        agent = self.agent
        capability = self.automatic_compaction_capability
        if params.get("automaticCompactionProtection") is not None:
            capability = COMPACTION.automatic_capability(SOURCE, COMMIT, type(agent), getattr(agent, "context_compressor", None))
        context = {key: (self.ctx or {}).get(key) for key in ("threadId", "runId", "epoch")}
        binding = {"ctx": context, "sessionPath": self.params.get("sessionPath"), "modelId": self.params.get("modelId"), "accountId": self.params.get("accountId")}
        def current():
            actual = {"ctx": {key: (self.ctx or {}).get(key) for key in context}, "sessionPath": self.params.get("sessionPath"), "modelId": self.params.get("modelId"), "accountId": self.params.get("accountId")}
            if self.agent is not agent or not self.foreground_active or not self.active_owner or self.cancelled.is_set() or actual != binding or self.current_ctx().get("phase") != "foreground":
                raise COMPACTION.ProtectionError("HOST_REVOKED")
            self.guard_home()
        return COMPACTION.contain_automatic(agent, params.get("automaticCompactionProtection"), binding, current,
            lambda receipt: self.event("compaction_refused", receipt), capability)

    def save_each_step(self, agent):
        """Save the chat whenever the engine reaches a durable point: before the first request and before each
        tool runs. A closed app then loses neither the message nor the finished steps."""
        flush = agent._flush_messages_to_session_db
        def step(messages, conversation_history=None):
            flush(messages, conversation_history)
            if self.agent is agent and self.foreground_active:
                self.history = self.saved_prefix + copy.deepcopy(messages)
                self.save_session()
        agent._flush_messages_to_session_db = step

    def save_session(self, committed=None):
        self.guard_home()
        path = self.params.get("sessionPath")
        if path:
            from utils import atomic_json_write
            atomic_json_write(Path(path), {"format": "hermes-source-session-v1", "sourceCommit": COMMIT,
                "identity": self.agent_identity, "sessionId": self.agent.session_id if self.agent else None,
                "ownership": self.history_ownership(self.params),
                "messages": self.history})
            if committed is not None:
                committed()
            self.guard_home()

    def native_compaction(self, params, messages):
        agent, context = self.agent, copy.deepcopy(self.ctx)
        binding = {"threadId": (self.ctx or {}).get("threadId"), "modelId": self.params.get("modelId"), "accountId": self.params.get("accountId")}
        if params.get("compactionProtection") is not None:
            maintenance = params.get("compactionContext")
            # The retained conversation ctx remains the native session owner.
            # This distinct host context owns only the protected maintenance.
            if not isinstance(maintenance, dict) or set(maintenance) != {"threadId", "runId", "epoch"} or maintenance.get("threadId") != binding["threadId"] or type(maintenance.get("epoch")) is not int:
                raise COMPACTION.ProtectionError("SOURCE_MISMATCH")
            binding.update({"runId": maintenance["runId"], "epoch": maintenance["epoch"]})
        def current():
            if self.agent is not agent or self.ctx != context or not self.active_owner or self.cancelled.is_set() or self.current_ctx().get("phase") != "foreground":
                raise COMPACTION.ProtectionError("HOST_REVOKED")
            self.guard_home()
        return COMPACTION.protect(agent, params.get("compactionProtection"), messages, self.params.get("sessionPath"), binding, current,
            lambda request: self.host_call("$context.compaction.commit", request), self.compaction_protection_capability)

    @staticmethod
    def binding_identity(params):
        binding = {key: params.get(key) for key in ("sessionId", "sessionPath", "modelId", "accountId", "thinkingLevel", "hostTools", "skillPolicy", "systemPrompt", "maxIterations", "automaticCompactionProtection")}
        binding["threadId"] = (params.get("ctx") or {}).get("threadId")
        return json.dumps(binding, sort_keys=True)

    @staticmethod
    def history_ownership(params):
        return {"threadId": (params.get("ctx") or {}).get("threadId") or params.get("threadId"),
                "accountId": params.get("accountId"), "sessionPath": params.get("sessionPath"), "sourceCommit": COMMIT}

    @classmethod
    def same_thread_history(cls, ownership, params):
        # The account is recorded, not compared: the user may continue a thread on another account or provider.
        expected = cls.history_ownership(params)
        return isinstance(ownership, dict) and set(ownership) == set(expected) and all(
            ownership[key] == expected[key] for key in ("threadId", "sessionPath", "sourceCommit"))

    def forget_stop(self):
        self.cancelled.clear()
        if self.agent is not None:
            # A stopped turn can end without taking the stop back, and then the next turn would stop at once.
            self.agent.clear_interrupt()

    def cancel(self):
        self.cancelled.set()
        if self.integrations is not None:
            self.integrations.cancel_hook_processes()
        agent = self.agent
        if agent is not None:
            agent.interrupt("Host cancelled the run", hard_cancel=True)
            from agent.background_review import cancel_background_review_for_live_turn
            cancel_background_review_for_live_turn(agent)
            if getattr(agent, "client", None):
                agent.client.close()
        return {"accepted": True}

    def cancel_background(self):
        agent = self.agent
        if agent is None:
            return {"cancelled": True}
        from agent.background_review import cancel_background_review_for_live_turn
        review = getattr(agent, "_background_review_run", None)
        cancel_background_review_for_live_turn(agent)
        if review is not None and not review.request_done.wait(timeout=10):
            # The source's foreground-priority timeout is not evidence that the
            # host may release a native-account/process owner.
            raise RuntimeError("Background review has not settled; retain its owner")
        return {"cancelled": True}

    def bind_maintenance(self, params, allow_restored=False):
        with self.state_lock:
            if self.active_owner:
                raise RuntimeError("Maintenance requires an idle retained source agent")
            if self.agent is None and allow_restored:
                thread = (params.get("ctx") or {}).get("threadId")
                if not isinstance(thread, str) or not thread:
                    raise PermissionError("Maintenance requires an owned thread")
                expected = self.home / "sessions" / (hashlib.sha256(thread.encode("utf-8")).hexdigest() + ".json")
                if not params.get("sessionPath") or Path(os.path.abspath(params["sessionPath"])) != expected:
                    raise PermissionError("Maintenance source path does not match its thread")
                self.guard_home()
                saved = json.loads(expected.read_text(encoding="utf-8"))
                ownership = saved.get("ownership")
                if ownership is None and saved.get("identity"):
                    ownership = self.history_ownership(json.loads(saved["identity"]))
                if saved.get("sourceCommit") != COMMIT or not self.same_thread_history(ownership, params):
                    raise PermissionError("Maintenance history belongs to another source owner")
                self.params = dict(params)
                self.ctx = params.get("ctx")
                self.policy = copy.deepcopy(params.get("skillPolicy") or {})
                self.history = saved["messages"]
            elif self.agent is None:
                raise RuntimeError("Compaction requires a retained source agent")
            for key in ("modelId", "accountId", "sessionPath"):
                if params.get(key) != self.params.get(key):
                    raise PermissionError("Maintenance belongs to another source session binding")
            if params.get("ctx") is not None and params["ctx"] != self.ctx:
                raise PermissionError("Maintenance context does not own this source session")
            if not params.get("brokerURL") or not params.get("jobKey"):
                raise ValueError("Maintenance requires a captured native broker owner")
            for name, key in (("HARNESS_HERMES_BROKER_URL", "brokerURL"), ("HARNESS_HERMES_JOB_KEY", "jobKey")):
                self.params[key] = params[key]
                os.environ[name] = str(params[key])
            self.params["inputIds"] = []
            self.followups = {}
            self.native_usage = []
            self.forget_stop()
            self.active_owner = True

    def capture_bytes(self, path: Path, remaining: int) -> bytes:
        """Bound before reading/decoding, and refuse file substitution during the read."""
        identity = lambda info: (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)

        def capture_stat():
            info = path.stat()
            if info.st_size > remaining:
                raise ValueError("Package capture exceeds the 32MiB aggregate raw-byte bound")
            if os.name != "nt":
                return info
            # Windows stat() can expose creation time where fstat() exposes change time.
            # Use comparable handles, retaining the immediate pathname identity check.
            with path.open("rb") as metadata_file:
                opened = os.fstat(metadata_file.fileno())
            if identity(info)[:4] != identity(opened)[:4]:
                raise SourceConflictError("Canonical package changed during capture")
            return opened

        self.check_node(path)
        before = capture_stat()
        with path.open("rb") as source_file:
            opened = os.fstat(source_file.fileno())
            data = source_file.read(remaining + 1)
            finished = os.fstat(source_file.fileno())
        self.check_node(path)
        after = capture_stat()
        if len(data) > remaining:
            raise ValueError("Package capture exceeds the 32MiB aggregate raw-byte bound")
        if not identity(before) == identity(opened) == identity(finished) == identity(after):
            raise SourceConflictError("Canonical package changed during capture")
        return data

    def capture_directory(self, name: str) -> Path:
        # The original finder reads whole documents before slicing frontmatter.
        # Keep its directory-before-display-name lookup without unbounded reads.
        from tools import skill_manager_tool as sm, skill_usage as su
        from agent.skill_utils import parse_frontmatter
        root = (self.home / "skills").resolve()
        candidates = list(sm._iter_skill_dirs(root))
        for directory in candidates:
            if directory.name == name or directory.relative_to(root).as_posix() == name:
                return directory
        remaining = MAX_FRAME_BYTES
        matches = []
        for directory in candidates:
            data = self.capture_bytes(directory / "SKILL.md", remaining)
            remaining -= len(data)
            metadata, _ = parse_frontmatter(data.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")[:4000])
            display = metadata.get("name")
            if isinstance(display, str) and display[:sm.MAX_NAME_LENGTH] == name:
                matches.append(directory)
        if len(matches) == 1:
            return matches[0]
        if matches:
            raise ValueError("Canonical package display name is ambiguous")
        for main in su._archive_dir().rglob("SKILL.md"):
            data = self.capture_bytes(main, remaining)
            remaining -= len(data)
            metadata, _ = parse_frontmatter(data.decode("utf-8-sig"))
            if metadata.get("name", main.parent.name) == name:
                return main.parent
        raise ValueError("Skill does not exist")

    def capture_metadata(self, name: str) -> tuple:
        from tools import skill_usage as su, skill_ledger as sl
        usage_path, ledger_path = su._usage_file(), sl.ledger_path()
        usage_bytes = self.capture_bytes(usage_path, MAX_FRAME_BYTES) if usage_path.exists() else b"{}"
        ledger_bytes = self.capture_bytes(ledger_path, MAX_FRAME_BYTES) if ledger_path.exists() else b""
        usage = json.loads(usage_bytes.decode("utf-8-sig"))
        if not isinstance(usage, dict):
            raise ValueError("Canonical usage is unavailable")
        versions, entry_ids = [], []
        for line in ledger_bytes.decode("utf-8-sig").splitlines():
            if not line.strip():
                continue
            entry = json.loads(line)
            if not isinstance(entry, dict):
                raise ValueError("Canonical ledger is unavailable")
            entry_ids.append(entry.get("id"))
            if entry.get("skill") == name:
                versions.append(entry)
        versions.reverse()
        if versions:
            # Public historical inspect resolves IDs globally. A duplicate ID
            # can select another skill or an earlier after-state of this skill.
            tip = versions[0].get("id")
            if not isinstance(tip, str) or not tip or entry_ids.count(tip) != 1:
                raise ValueError("Canonical historical tip ID is unavailable or ambiguous")
        return su._backfilled(usage.get(name)), versions, (usage_bytes, ledger_bytes)

    def capture_package_bytes(self, directory: Path) -> tuple:
        from tools import skill_manager_tool as sm
        if not directory.resolve().is_relative_to((self.home / "skills").resolve()):
            raise PermissionError("Only app-owned skill packages can be captured")
        paths = [p.relative_to(directory).as_posix() for p in sorted(directory.rglob("*")) if p.is_file()]
        if "SKILL.md" not in paths:
            raise ValueError("Canonical package has no SKILL.md")
        def identity(path):
            info = path.stat()
            return info.st_dev, info.st_ino
        identities = {".": identity(directory)}
        result, remaining = {}, MAX_FRAME_BYTES
        for relative in paths:
            target = directory / "SKILL.md"
            if relative != "SKILL.md":
                target, error = sm._resolve_supporting_file(directory, relative)
                if error:
                    raise ValueError(error.get("error", "Invalid supporting file"))
            identities[relative] = identity(target)
            data = self.capture_bytes(target, remaining)
            remaining -= len(data)
            result[relative] = data
        return result, identities

    def capture_skill(self, name: str) -> dict:
        """One read-only package attempt; dispatch owns skill_lock and expected CAS."""
        from agent.skill_utils import parse_frontmatter
        from tools import skills_tool as st, skill_ledger as sl
        self.guard_home()
        directory = self.capture_directory(name)
        usage, versions, metadata_bytes = self.capture_metadata(name)
        raw, identities = self.capture_package_bytes(directory)
        hashes = {path: hashlib.sha256(data).hexdigest() for path, data in raw.items()}
        # Path.read_text(utf-8-sig) uses universal newlines for current files.
        decoded = {path: data.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n") for path, data in raw.items()}
        document = decoded.pop("SKILL.md")
        metadata, body = parse_frontmatter(document)
        inspection = {"name": metadata.get("name", name), "description": metadata.get("description", ""),
            "category": st._get_category_from_path(directory / "SKILL.md"), "document": document, "content": body,
            "frontmatter": metadata, "files": list(raw), "fileHashes": hashes, "usage": usage, "versions": versions}
        result = {"inspection": inspection, "files": decoded}
        if versions:
            # Reconstruct the same original delta ledger as historical inspect.
            # A tip is attached only when every referenced blob reproduces this capture.
            state = {}
            for entry in reversed(versions):
                after = {part["path"]: part for part in entry.get("after") or []}
                for part in entry.get("before") or []:
                    if part["path"] not in after:
                        state.pop(part["path"], None)
                state.update(after)
            main = next((part for part in state.values() if Path(part["path"]).name == "SKILL.md"), None)
            if main is None:
                raise ValueError("Canonical ledger tip has no historical package")
            historical_directory = Path(main["path"]).parent.resolve()
            if not historical_directory.is_relative_to((self.home / "skills").resolve()):
                raise PermissionError("Only app-owned historical packages can be captured")
            historical = {Path(part["path"]).relative_to(historical_directory).as_posix(): part["sha256"] for part in state.values()}
            if historical != hashes:
                raise SourceConflictError("Canonical ledger tip does not reproduce current file hashes")
            remaining = MAX_FRAME_BYTES
            for path, digest in historical.items():
                if not isinstance(digest, str) or re.fullmatch("[a-f0-9]{64}", digest) is None:
                    raise ValueError("Canonical historical blob hash is invalid")
                data = self.capture_bytes(sl.blobs_dir() / digest, remaining)
                remaining -= len(data)
                if hashlib.sha256(data).hexdigest() != digest or data != raw[path]:
                    raise SourceConflictError("Canonical historical blob does not reproduce current bytes")
                # Historical inspect intentionally retains raw newline spelling.
                # Compare only its existing universal-newline equivalent; exact
                # raw hashes and bytes above remain mandatory for sourceId custody.
                historical_text = data.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
                if historical_text != (document if path == "SKILL.md" else decoded[path]):
                    raise SourceConflictError("Canonical historical text does not reproduce current text")
            result["sourceId"] = versions[0]["id"]
        current, current_identities = self.capture_package_bytes(directory)
        if current_identities != identities or {path: hashlib.sha256(data).hexdigest() for path, data in current.items()} != hashes:
            raise SourceConflictError("Canonical package custody, paths or bytes changed during capture")
        if self.capture_metadata(name)[2] != metadata_bytes or self.capture_directory(name) != directory:
            raise SourceConflictError("Canonical package descriptor changed during capture")
        self.guard_home()
        frame_data({"id": getattr(self.library_context, "request_id", None), "result": result})
        return result

    def skills(self, method, params, _guard=True):
        if _guard:
            self.guard_home()
        from tools import skills_tool as st, skill_manager_tool as sm, skill_usage as su, skill_ledger as sl, write_approval as wa
        if method == "skills.snapshot":
            catalog = {"skills": st.find_all_skills(skip_disabled=True), "usage": su.load_usage(), "archived": su.list_archived_skill_names()}
            names = {row["name"] for row in catalog["skills"]} | set(catalog["archived"])
            inspections = {}
            for name in sorted(names):
                value = self.skills("skills.inspect", {"name": name}, _guard=False)
                inspections[name] = {key: item for key, item in value.items() if key not in {"document", "content", "frontmatter"}}
            self.guard_home()
            return {"catalog": catalog, "inspections": inspections, "proposals": wa.list_pending(wa.SKILLS)}
        if method == "skills.compose":
            from agent.skill_utils import parse_frontmatter
            from hermes_yaml import safe_dump
            document = params.get("document") or ""
            metadata, previous_body = parse_frontmatter(document)
            body = params.get("content", previous_body)
            if "oldText" in params or "newText" in params:
                if "content" in params or type(params.get("oldText")) is not str or type(params.get("newText")) is not str:
                    raise ValueError("Choose a body rewrite or one complete text patch")
                from tools.fuzzy_match import fuzzy_find_and_replace
                body, count, strategy, error = fuzzy_find_and_replace(previous_body, params["oldText"], params["newText"])
                if error:
                    raise ValueError(error)
            changed = False
            for key in ("name", "description"):
                if key in params and metadata.get(key) != params[key]:
                    metadata[key] = params[key]
                    changed = True
            if document.startswith("---") and not changed:
                prefix = document[:len(document) - len(previous_body)]
                return {"document": prefix + body, "content": body, "frontmatter": metadata}
            return {"document": "---\n" + safe_dump(metadata, sort_keys=False) + "---\n\n" + body, "content": body, "frontmatter": metadata}
        if method == "skills.list":
            return {"skills": st.find_all_skills(skip_disabled=True), "usage": su.load_usage(), "archived": su.list_archived_skill_names()}
        if method == "skills.view":
            return parse_result(st.skill_view(params["name"], file_path=params.get("file_path"), preprocess=False))
        if method == "skills.inspect":
            from agent.skill_utils import parse_frontmatter
            found = sm._find_skill(params["name"])
            if found is None:
                archived = su._match_skill_dir(su._archive_dir().rglob("SKILL.md"), params["name"])
                found = {"path": archived} if archived else None
            # Original ledger readers collapse permission/decoding failures to
            # empty history. Read metadata once so absence is actually known.
            versions_verified = True
            try:
                try:
                    ledger_bytes = sl.ledger_path().read_bytes()
                except FileNotFoundError:
                    ledger_bytes = b""
                entries = []
                for line in ledger_bytes.decode("utf-8-sig").splitlines():
                    if not line.strip():
                        continue
                    entry = json.loads(line)
                    if not isinstance(entry, dict) or not isinstance(entry.get("id"), str) or not entry["id"] or not isinstance(entry.get("skill"), str) or not entry["skill"]:
                        raise ValueError("Canonical ledger metadata is invalid")
                    entries.append(entry)
                entries.reverse()
                versions = [entry for entry in entries if entry["skill"] == params["name"]]
                revision = next((entry for entry in entries if entry["id"] == params["revisionId"]), None) if params.get("revisionId") else None
            except (OSError, UnicodeError, ValueError):
                if params.get("revisionId"):
                    raise
                versions_verified, versions, revision = False, [], None
            if params.get("revisionId") and revision is None:
                raise SkillSourceUnavailableError()
            if revision is not None and revision.get("skill") != params["name"]:
                raise ValueError("Revision does not belong to this skill")
            if revision is not None:
                # Original entries contain changed paths only. This is the UI's
                # read projection of those original blobs, not a new writer.
                state = {}
                for item in reversed(versions):
                    after = {part["path"]: part for part in item.get("after") or []}
                    for part in item.get("before") or []:
                        if part["path"] not in after:
                            state.pop(part["path"], None)
                    state.update(after)
                    if item["id"] == revision["id"]:
                        break
                snapshots = list(state.values())
                main = next((item for item in snapshots if Path(item["path"]).name == "SKILL.md"), None)
                if main is None:
                    raise SkillSourceUnavailableError()
                directory = Path(main["path"]).parent.resolve()
                if not directory.is_relative_to((self.home / "skills").resolve()):
                    raise PermissionError("Only app-owned skill packages can be inspected")
                data = sl.read_blob(main["sha256"])
                if data is None:
                    # Upstream also returns None for unreadable/invalid blobs.
                    # Only a confirmed missing referenced blob means retirement.
                    if isinstance(main["sha256"], str) and re.fullmatch(r"[0-9a-f]+", main["sha256"]):
                        try:
                            (sl.blobs_dir() / main["sha256"]).stat()
                        except FileNotFoundError:
                            raise SkillSourceUnavailableError() from None
                    raise ValueError("Revision blob is unavailable")
                document = data.decode("utf-8-sig")
                files = [Path(item["path"]).relative_to(directory).as_posix() for item in snapshots]
            elif found is not None:
                directory = found["path"].resolve()
                if not directory.is_relative_to((self.home / "skills").resolve()):
                    raise PermissionError("Only app-owned skill packages can be inspected")
                document = (directory / "SKILL.md").read_text(encoding="utf-8-sig")
                files = [p.relative_to(directory).as_posix() for p in sorted(directory.rglob("*")) if p.is_file() and p.resolve().is_relative_to(directory)]
            else:
                raise ValueError("Skill does not exist")
            metadata, body = parse_frontmatter(document)
            result = {"name": metadata.get("name", params["name"]), "description": metadata.get("description", ""),
                "category": st._get_category_from_path(directory / "SKILL.md"), "document": document, "content": body, "frontmatter": metadata,
                "files": files, "usage": su.get_record(params["name"]), "versions": versions,
                **({"versionsVerified": False} if not versions_verified else {})}
            if revision:
                result["fileHashes"] = {Path(item["path"]).relative_to(directory).as_posix(): item["sha256"] for item in snapshots}
            else:
                hashes = {}
                for relative in files:
                    hasher = hashlib.sha256()
                    with (directory / relative).open("rb") as source_file:
                        while chunk := source_file.read(1024 * 1024):
                            hasher.update(chunk)
                    hashes[relative] = hasher.hexdigest()
                result["fileHashes"] = hashes
            if params.get("file_path"):
                target, error = sm._resolve_supporting_file(directory, params["file_path"])
                if error:
                    raise ValueError(error.get("error", "Invalid supporting file"))
                if revision:
                    item = next((item for item in snapshots if Path(item["path"]).resolve() == target.resolve()), None)
                    data = sl.read_blob(item["sha256"]) if item else None
                    if data is None:
                        if item and isinstance(item["sha256"], str) and re.fullmatch(r"[0-9a-f]+", item["sha256"]):
                            try:
                                (sl.blobs_dir() / item["sha256"]).stat()
                            except FileNotFoundError:
                                raise SkillSourceUnavailableError() from None
                        raise ValueError("Supporting file is absent in this revision")
                    result["fileContent"] = data.decode("utf-8-sig")
                else:
                    result["fileContent"] = target.read_text(encoding="utf-8-sig")
                result["filePath"] = params["file_path"]
            return result
        if method == "skills.stage":
            result = wa.stage_write(wa.SKILLS, params["payload"], summary=params.get("summary", "Imported pending skill write"), origin=params.get("origin", "foreground"))
        elif method == "skills.import":
            # Existing committed host library bytes were already accepted. This
            # explicit migration RPC uses the source's normal approved replay;
            # pending legacy proposals use skills.stage and remain pending.
            result = parse_result(sm.apply_skill_pending(params["payload"]))
        elif method == "skills.manage":
            # This is a direct, authorized user library RPC. Model calls go
            # exclusively through the guarded original registry handler above.
            result = parse_result(sm.apply_skill_pending(params))
        elif method == "skills.flags":
            name = params["name"]
            for key in ("enabled", "protected", "pinned", "archived", "managed", "legacyFresh"):
                if key in params and type(params[key]) is not bool:
                    raise ValueError("Skill flags must be actual booleans")
            legacy = params.get("legacyUsage")
            def stamp(value):
                if value is None:
                    return None
                if type(value) is not str:
                    raise ValueError("Legacy timestamps must be ISO text")
                parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
                if parsed.tzinfo is None:
                    raise ValueError("Legacy timestamps require a timezone")
                return parsed.astimezone(timezone.utc)
            if legacy is not None:
                if (type(legacy) is not dict or type(legacy.get("id")) is not str or not legacy["id"]
                        or any(type(legacy.get(key)) is not int or legacy[key] < 0 for key in ("count", "patchCount"))):
                    raise ValueError("Legacy usage must contain verified counters and an import identity")
                for key in ("createdAt", "updatedAt", "lastUsedAt"):
                    stamp(legacy.get(key))
            if any(key in params for key in ("enabled", "protected", "pinned", "legacyUsage")):
                def apply_controls(record):
                    baseline = record.get("harness_pin_baseline")
                    if type(baseline) is not bool:
                        baseline = bool(record.get("pinned", False))
                    if "pinned" in params:
                        baseline = params["pinned"]
                    for key in ("enabled", "protected"):
                        if key in params:
                            record["harness_" + key] = params[key]
                    controlled = record.get("harness_enabled") is False or record.get("harness_protected") is True
                    record["pinned"] = baseline or controlled
                    record["harness_pin_baseline"] = baseline if controlled else None
                    if legacy is not None and not record.get("harness_legacy_usage"):
                        fresh = params.get("legacyFresh") is True
                        for old, new in (("count", "use_count"), ("patchCount", "patch_count")):
                            record[new] = legacy[old] if fresh else max(int(record.get(new) or 0), legacy[old])
                        for old, new, earliest in (("createdAt", "created_at", True), ("lastUsedAt", "last_used_at", False), ("updatedAt", "last_patched_at", False)):
                            if old == "updatedAt" and legacy["patchCount"] == 0:
                                continue
                            previous, incoming = stamp(record.get(new)), stamp(legacy.get(old))
                            if fresh or incoming is not None and (previous is None or (incoming < previous if earliest else incoming > previous)):
                                record[new] = legacy.get(old)
                        record["harness_legacy_usage"] = copy.deepcopy(legacy)
                    return True
                if not su._mutate(name, apply_controls, require_curation_eligible=True):
                    return {"success": False, "message": "Original Hermes usage writer refused the atomic control update"}
            if params.get("managed") is True:
                ok, message = su.adopt_skill(name)
                if not ok:
                    return {"success": False, "message": message}
            if params.get("archived") is True:
                ok, message = su.archive_skill(name)
                result = {"success": ok, "message": message}
            elif params.get("archived") is False:
                ok, message = su.restore_skill(name)
                result = {"success": ok, "message": message}
            else:
                result = {"success": True, "record": su.get_record(name)}
        elif method == "skills.versions":
            return sl.list_entries(skill=params.get("name"), limit=params.get("limit"))
        elif method == "skills.rollback":
            ok, message = sl.rollback_entry(params["id"])
            result = {"success": ok, "message": message}
        elif method == "skills.proposals":
            return wa.list_pending(wa.SKILLS)
        elif method == "skills.decide":
            if type(params.get("approve")) is not bool:
                raise ValueError("Approval must be an explicit boolean")
            if not re.fullmatch(r"[0-9a-f]{8}", params["id"]):
                raise ValueError("Invalid upstream pending identifier")
            pending = wa.get_pending(wa.SKILLS, params["id"])
            if pending is None:
                raise ValueError("Pending source write does not exist")
            if params.get("approve"):
                result = parse_result(sm.apply_skill_pending(pending["payload"]))
                if result.get("success"):
                    wa.discard_pending(wa.SKILLS, params["id"])
            else:
                result = {"success": wa.discard_pending(wa.SKILLS, params["id"])}
        elif method == "skills.curate":
            from agent.curator import run_curator_review, _resolve_review_runtime
            if type(params.get("consolidate", False)) is not bool or type(params.get("dryRun", False)) is not bool:
                raise ValueError("Curation options must be actual booleans")
            if params.get("consolidate"):
                from hermes_cli.config import load_config_readonly
                binding = _resolve_review_runtime(load_config_readonly())
                if binding.provider != "harness" or binding.model != params.get("modelId") or binding.explicit_api_key or binding.explicit_base_url:
                    raise PermissionError("Original curator routing does not match the captured native model")
                self.bind_maintenance(params, allow_restored=True)
                try:
                    result = run_curator_review(synchronous=True, dry_run=params.get("dryRun", False), consolidate=True)
                finally:
                    with self.state_lock:
                        self.active_owner = False
            else:
                result = run_curator_review(synchronous=True, dry_run=params.get("dryRun", False), consolidate=False)
        else:
            raise ValueError("Unknown skills method")
        self.guard_home()
        self.event("library", {"reason": method})
        return result

    def dispatch(self, method, params):
        if method == "hello":
            return self.hello(params)
        if not self.ready:
            raise RuntimeError("hello must succeed before using the worker")
        if method == "integrations.refresh":
            return self.refresh_integrations(params.get("config") or {}, params.get("projectRoot"), revoke=True, disabled_ids=params.get("disabledIds"), revision=params.get("integrationRevision"))
        if method == "skills.tool":
            return self.shared_skill_tool(params)
        if method == "skills.releaseOwner":
            context = params.get("ctx") or {}
            key = tuple(context.get(field) for field in ("threadId", "runId", "epoch", "accountId"))
            with self.skill_lock:
                for identity in list(self.library_read_marks):
                    if identity[:4] == key:
                        self.library_read_marks.pop(identity, None)
            return {"released": True}
        if method == "learn.prompt":
            from agent.learn_prompt import build_learn_prompt
            return {"prompt": build_learn_prompt(params.get("request", ""))}
        if method.startswith("skills."):
            from tools.skill_ledger import set_ledger_actor, reset_ledger_actor
            def invoke():
                token = set_ledger_actor("user") if method in {"skills.manage", "skills.import", "skills.flags", "skills.rollback", "skills.decide"} else None
                try:
                    if method == "skills.capture":
                        name, expected = params.get("name"), params.get("expected")
                        if not isinstance(name, str) or not name or not isinstance(expected, dict) or set(expected) != {name} or not isinstance(expected[name], dict) or not expected[name]:
                            raise ValueError("Package capture requires exactly its named expected descriptor")
                        captured = self.capture_skill(name)
                        self.check_expected(expected, {name: captured["inspection"]})
                        return captured
                    self.check_expected(params.get("expected"))
                    return self.skills(method, {key: value for key, value in params.items() if key != "expected"})
                finally:
                    if token is not None:
                        reset_ledger_actor(token)
            if method == "skills.curate" and params.get("consolidate"):
                return invoke()  # The original fork's tool threads acquire skill_lock themselves.
            with self.skill_lock:
                return invoke()
        if method == "agent.start":
            return self.start(params)
        if method == "agent.followUp":
            with self.state_lock:
                if not self.agent or not self.foreground_active:
                    return {"accepted": False}
                ticket = params.get("inputId") or uuid.uuid4().hex
                if ticket in self.followups:
                    raise ValueError("Follow-up input already belongs to this run")
                accepted = bool(self.agent.steer(params["prompt"], ticket=ticket))
                if accepted:
                    self.followups[ticket] = params["prompt"]
                return {"accepted": accepted, "inputId": ticket}
        if method == "agent.cancel":
            return self.cancel()
        if method == "agent.cancelBackground":
            return self.cancel_background()
        if method == "agent.history":
            return {"messages": copy.deepcopy(self.history),
                    "historySha256": hashlib.sha256(json.dumps(self.history, sort_keys=True, default=str).encode("utf8")).hexdigest()}
        if method == "agent.compact":
            self.bind_maintenance(params)
            try:
                self.guard_home()
                expected = params.get("expectedHistorySha256")
                if expected is not None:
                    actual = hashlib.sha256(json.dumps(self.history, sort_keys=True, default=str).encode("utf8")).hexdigest()
                    if expected != actual:
                        return {"compacted": False, "mismatch": True, "historySha256": actual, "messages": copy.deepcopy(self.history)}
                if getattr(self.agent, "client", None):
                    self.agent.client.close()
                before = copy.deepcopy(self.history)
                protection = None
                # The user asked for a summary. Without one the conversation stays as it is,
                # while an automatic compaction may still fall back to a shorter list of facts.
                compressor = getattr(self.agent, "context_compressor", None)
                fallback_allowed = getattr(compressor, "abort_on_summary_failure", None)
                if fallback_allowed is not None:
                    compressor.abort_on_summary_failure = True
                try:
                    with self.native_compaction(params, before) as protection:
                        messages, _ = self.agent._compress_context(copy.deepcopy(before), self.agent._cached_system_prompt or "", force=True)
                        if protection is not None:
                            protection.ready_for_application(messages)
                            # No SessionDB was introduced. The original worker's
                            # native session file remains the active transcript.
                            self.history = messages
                            def committed():
                                protection.committed, protection.active_messages = True, copy.deepcopy(messages)
                            try:
                                self.save_session(committed)
                            except Exception:
                                if not protection.committed:
                                    self.history = before
                                    raise
                                # The atomic native session write returned. A
                                # later custody failure cannot undo that fact.
                except COMPACTION.ProtectionError as failure:
                    if protection is None:
                        raise
                    protection.reason = failure.reason
                    messages = before
                finally:
                    if fallback_allowed is not None:
                        compressor.abort_on_summary_failure = fallback_allowed
                if protection is not None:
                    messages = protection.active_messages if protection.committed else before
                else:
                    self.history = messages
                    self.save_session()
                unchanged = {}
                if messages == before:
                    failed = getattr(compressor, "_last_compress_aborted", False) is True
                    unchanged = {"unchanged": "summary_failed" if failed else "not_needed", "detail": str(getattr(compressor, "_last_summary_error", None) or "")[:500]}
                return {"messages": messages, "compacted": messages != before, **unchanged, "usage": list(self.native_usage), **({"protection": protection.receipt()} if protection is not None else {})}
            finally:
                with self.state_lock:
                    self.active_owner = False
        if method == "agent.dispose":
            self.cancel()
            if self.thread and self.thread.is_alive():
                self.thread.join(timeout=10)
            if self.thread and self.thread.is_alive():
                raise RuntimeError("Hermes has not settled; owner must retain its process lease")
            if self.agent:
                self.agent.close()
                self.agent = None
            if self.integrations is not None:
                self.integrations.dispose()
            return {"disposed": True}
        raise ValueError("Unknown worker method: " + method)


METHODS = ["hello", "learn.prompt", "skills.tool", "skills.releaseOwner", "integrations.refresh", "skills.list", "skills.snapshot", "skills.capture", "skills.view", "skills.inspect", "skills.compose", "skills.manage", "skills.import", "skills.stage", "skills.flags", "skills.versions", "skills.rollback", "skills.proposals", "skills.decide", "skills.curate", "agent.start", "agent.followUp", "agent.cancel", "agent.cancelBackground", "agent.history", "agent.compact", "agent.dispose"]


def main():
    worker = Worker()
    def serve(request):
        request_id = request.get("id")
        try:
            method = request["method"]
            worker.library_context.request_id = request_id
            result = worker.dispatch(method, request.get("params") or {})
            emit({"id": request_id, "result": result})
            if method == "agent.start":
                worker.thread.start()
        except Exception as exc:
            emit({"id": request_id, "error": {"code": getattr(exc, "code", type(exc).__name__), "message": str(exc)}})
        finally:
            worker.library_context.__dict__.pop("request_id", None)
    # Keep stdin available to return native tool/usage results while an RPC
    # (curation/compaction/cancellation included) is waiting for actual source work.
    rpc_executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix="HermesRPC")
    control_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="HermesControl")
    try:
        for line in sys.stdin:
            request_id = None
            try:
                if len(line.encode("utf-8")) > MAX_FRAME_BYTES:
                    raise ValueError("Worker request exceeds 32MiB")
                request = json.loads(line)
                if "hostResult" in request:
                    worker.receive_host_result(request["hostResult"])
                    continue
                request_id = request["id"]
                if request.get("method") == "hello":
                    # Upstream bootstrap legitimately reconfigures Windows stdio.
                    # Do that before another thread blocks reading the same stream.
                    serve(request)
                else:
                    executor = control_executor if request.get("method") in CONTROL_METHODS else rpc_executor
                    executor.submit(serve, request)
            except Exception as exc:
                emit({"id": request_id, "error": {"code": type(exc).__name__, "message": str(exc)}})
    finally:
        worker.cancelled.set()
        if worker.agent:
            try:
                worker.cancel()
                worker.agent.close()
            except Exception:
                pass
        rpc_executor.shutdown(wait=False, cancel_futures=True)
        control_executor.shutdown(wait=False, cancel_futures=True)


if __name__ == "__main__":
    main()
