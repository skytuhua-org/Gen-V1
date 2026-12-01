"""Source custody and original Hermes behavior; no credentials or model calls."""
import hashlib
import importlib
import json
from pathlib import Path
import sys
import unittest
from tempfile import TemporaryDirectory
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / 'third-party' / 'hermes-agent'
SOURCE = VENDOR / 'upstream'
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / '.harness-hermes-python-deps'))
sys.path.insert(0, str(SOURCE))


class OriginalHermesSource(unittest.TestCase):
    def test_every_vendored_file_matches_its_official_blob_and_sha256(self):
        manifest = json.loads((VENDOR / 'UPSTREAM_MANIFEST.json').read_text(encoding='utf-8'))
        self.assertEqual(manifest['commit'], 'c627ec84664d43e0b18b95d9d86d8963747d56c7')
        paths = [item['path'] for item in manifest['files']]
        self.assertEqual(len(paths), len(set(paths)), 'Source manifest contains duplicate paths')
        self.assertEqual(set(paths), {path.relative_to(SOURCE).as_posix()
                                    for path in SOURCE.rglob('*') if path.is_file()})
        self.assertTrue({'run_agent.py', 'agent/acp_client.py', 'agent/background_review.py',
                         'agent/curator.py', 'agent/learn_prompt.py', 'agent/turn_finalizer.py',
                         'tools/skills_tool.py', 'tools/skill_manager_tool.py',
                         'tools/skill_manager_batch.py', 'tools/skill_manager_guards.py',
                         'tools/skill_usage.py', 'tools/skill_ledger.py'}.issubset(paths))
        for item in manifest['files']:
            data = (SOURCE / item['path']).read_bytes()
            self.assertEqual(len(data), item['bytes'], item['path'])
            self.assertEqual(hashlib.sha1(b'blob ' + str(len(data)).encode() + b'\0' + data).hexdigest(), item['gitBlob'], item['path'])
            self.assertEqual(hashlib.sha256(data).hexdigest(), item['sha256'], item['path'])

    def test_original_session_database_retires_a_session(self):
        from hermes_state import SessionDB

        with TemporaryDirectory() as directory, SessionDB(Path(directory) / 'state.db') as state:
            session_id = state.create_session('vendor-source-contract', 'cli')
            self.assertIsNotNone(state.get_session(session_id))
            self.assertTrue(state.delete_session(session_id))
            self.assertIsNone(state.get_session(session_id))

    def test_original_session_database_formats_storage_errors(self):
        import hermes_state

        with patch.object(hermes_state, 'get_last_init_error', return_value='database is locked'):
            message = hermes_state.format_session_db_unavailable('Cannot load sessions')
        self.assertIn('Cannot load sessions', message)
        self.assertIn('locked', message.lower())

    def test_learn_executes_the_original_function(self):
        module = importlib.import_module('agent.learn_prompt')
        self.assertTrue(Path(module.__file__).resolve().is_relative_to(SOURCE))
        prompt = module.build_learn_prompt('what we just verified')
        self.assertIn('what we just verified', prompt)
        self.assertIn('Hermes', prompt)
        self.assertIn('60 characters', prompt)

    def test_fuzzy_patching_executes_the_original_function(self):
        module = importlib.import_module('tools.fuzzy_match')
        self.assertTrue(Path(module.__file__).resolve().is_relative_to(SOURCE))
        value, count, strategy, error = module.fuzzy_find_and_replace('one\n  two\nthree\n', 'one\n two', 'updated')
        self.assertIsNone(error)
        self.assertEqual(count, 1)
        self.assertIn('updated', value)

    def test_source_batch_limit_remains_twenty(self):
        module = importlib.import_module('tools.skill_manager_batch')
        self.assertTrue(Path(module.__file__).resolve().is_relative_to(SOURCE))
        self.assertEqual(module._BATCH_MAX_OPS, 20)

    def test_original_acp_flattens_the_same_structured_inference_fixture(self):
        from agent.acp_client import ACPClient

        literal = 'Keep "this quote", a newline\n and a slash \\ 日本語.'
        result = 'Result keeps "quotes" and 日本語.'
        arguments = {'query': literal}
        tool = {'name': 'fixture_lookup', 'description': 'Propose one lookup for the host.',
                'parameters': {'type': 'object', 'properties': {'query': {'type': 'string'}},
                               'required': ['query'], 'additionalProperties': False}}
        tool_call = {'type': 'function', 'function': {'name': tool['name'], 'arguments': arguments}}
        native_history = [
            {'role': 'system', 'content': 'Developer instructions belong to their own role.'},
            {'role': 'user', 'content': literal},
            {'role': 'assistant', 'content': '', 'tool_calls': [{**tool_call, 'id': 'call_fixture'}],
             'reasoning_details': 'opaque-synthetic-reasoning'},
            {'role': 'tool', 'content': result, 'tool_call_id': 'call_fixture'},
        ]
        text_reply = '<tool_call>' + json.dumps(tool_call, ensure_ascii=False) + '</tool_call>'
        client = object.__new__(ACPClient)
        with patch.object(client, '_run_prompt', return_value=(text_reply, 'synthetic thought')) as run:
            reply = client._create_chat_completion(model='gpt-6.1-sol', messages=native_history,
                                                   tools=[{'type': 'function', 'function': tool}])
        run.assert_called_once()
        prompt = run.call_args.args[0]
        self.assertIn('System:\nDeveloper instructions belong to their own role.', prompt)
        self.assertIn('User:\n' + literal, prompt)
        self.assertIn('Tool:\n' + result, prompt)
        self.assertIn(json.dumps(tool, ensure_ascii=False), prompt)
        self.assertNotIn('call_fixture', prompt)
        self.assertNotIn('opaque-synthetic-reasoning', prompt)
        message = reply.choices[0].message
        self.assertEqual(message.tool_calls[0].id, 'acp_call_1')
        self.assertEqual(json.loads(message.tool_calls[0].function.arguments), arguments)
        self.assertIsNone(message.reasoning_details)
        self.assertEqual(message.reasoning, 'synthetic thought')
        self.assertEqual(reply.usage.total_tokens, 0)

    def test_original_acp_parser_preserves_object_arguments_without_double_encoding(self):
        module = importlib.import_module('agent.acp_openai_bridge')
        arguments = {'operations': [{'action': 'create', 'name': 'protocol-proof',
                     'content': '# Quoted "source"\n\nPreserve Unicode: café.\n'}]}
        raw = '<tool_call>' + json.dumps({'id': 'proof', 'type': 'function',
              'function': {'name': 'skill_manage', 'arguments': arguments}}, ensure_ascii=False) + '</tool_call>'
        calls, cleaned = module.extract_tool_calls_from_text(raw)
        self.assertEqual(len(calls), 1)
        self.assertEqual(json.loads(calls[0].function.arguments), arguments)
        self.assertEqual(cleaned, '')


if __name__ == '__main__':
    unittest.main()
