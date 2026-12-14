#!/usr/bin/env python3
"""Run one M16 gate command, write its bounded log with the required
argv/cwd/exitCode/termination header, and print the command record as JSON."""
import argparse, json, locale, os, shutil, subprocess, sys, time
from datetime import datetime, timezone
from pathlib import Path

LOG_CAP = 60000
DEFAULT_ROOT = Path(__file__).resolve().parent.parent

def resolve_cwd(explicit_cwd=None):
    raw = explicit_cwd or os.environ.get('M16_ROOT') or str(DEFAULT_ROOT)
    path = Path(raw).resolve()
    if not path.is_dir():
        raise FileNotFoundError(f'M16 working root does not exist: {path}')
    return path.as_posix()

def resolve_node_executable():
    found = shutil.which('node')
    return Path(found).resolve().as_posix() if found else 'node'

def iso(ms):
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')

def run(argv, log_path, cap=LOG_CAP, cwd=None):
    resolved_cwd = resolve_cwd(cwd)
    node_exe = resolve_node_executable()
    started_ms = int(time.time() * 1000)
    exec_argv = ['pnpm.cmd'] + argv[1:] if (argv[0] == 'pnpm' and os.name == 'nt') else argv
    encoding = locale.getpreferredencoding(False)
    try:
        proc = subprocess.run(exec_argv, cwd=resolved_cwd, capture_output=True, text=True, timeout=7200, encoding=encoding, errors='replace')
        out = (proc.stdout or '') + (('\n' + proc.stderr) if proc.stderr else '')
        exit_code, termination = proc.returncode, 'NONE'
    except subprocess.TimeoutExpired as exc:
        # TimeoutExpired may carry bytes in text mode, or text after a Windows drain.
        def decoded(value):
            return value.decode(encoding, errors='replace') if isinstance(value, bytes) else value or ''

        output = decoded(exc.stdout)
        stderr = decoded(exc.stderr)
        out = (output + ('\n' + stderr if stderr else '')).replace('\r\n', '\n').replace('\r', '\n')
        exit_code, termination = 124, 'TIMEOUT'
    ended_ms = int(time.time() * 1000)
    body = out[-cap:] if len(out) > cap else out
    header = f'argv: {json.dumps(argv, separators=(",", ":"))}\ncwd: {resolved_cwd}\nexitCode: {exit_code}\ntermination: {termination}\n'
    with open(log_path, 'w', encoding='utf-8', newline='\n') as f:
        f.write(header + '\n' + body)
    record = {
        'argv': argv,
        'cwdIdentity': resolved_cwd,
        'executableIdentity': node_exe if argv[0] == 'node' else argv[0],
        'startedAt': iso(started_ms),
        'endedAt': iso(ended_ms),
        'exitCode': exit_code,
        'termination': termination,
        'boundedLogRef': log_path,
    }
    print(json.dumps(record))
    return exit_code

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Run one bounded M16 gate command.')
    parser.add_argument('argv_json', help='JSON array of command arguments')
    parser.add_argument('log_path', help='Output bounded log file path')
    parser.add_argument('--cwd', default=None, help='Explicit repository root (defaults to M16_ROOT or repo root)')
    args = parser.parse_args()
    try:
        sys.exit(run(json.loads(args.argv_json), args.log_path, cwd=args.cwd))
    except FileNotFoundError as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(2)
