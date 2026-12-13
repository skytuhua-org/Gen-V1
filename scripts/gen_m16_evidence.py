#!/usr/bin/env python3
"""Regenerate docs/implementation/v3/M16-verification.json for the M16
follow-up candidate: swap in fresh command records (new timestamps, exit codes
and log digests), recompute changedFiles, keep phases/cases/locks verbatim.
Usage: python scripts/gen_m16_evidence.py <records.json> --base <sha> [--root <dir>]"""
import argparse, json, hashlib, subprocess, os, sys
from pathlib import Path

DEFAULT_ROOT = Path(__file__).resolve().parent.parent
VPATH = 'docs/implementation/v3/M16-verification.json'

def sha(path):
    with open(path, 'rb') as f:
        return hashlib.sha256(f.read()).hexdigest()

def git(root, *args):
    return subprocess.run(['git', '-c', 'core.longpaths=true'] + list(args), cwd=root, check=True, capture_output=True, text=True).stdout.strip()

def main():
    parser = argparse.ArgumentParser(description='Regenerate M16 verification evidence from command records.')
    parser.add_argument('records_path', help='Path to JSON command records file')
    parser.add_argument('--root', default=None, help='Explicit repository root (defaults to M16_ROOT or repo root)')
    parser.add_argument('--base', default=None, help='Explicit base commit SHA (defaults to M16_BASE_SHA)')
    args = parser.parse_args()

    raw_root = args.root or os.environ.get('M16_ROOT') or str(DEFAULT_ROOT)
    root_path = Path(raw_root).resolve()
    if not root_path.is_dir():
        print(f'M16 repository root does not exist: {root_path}', file=sys.stderr)
        return 2
    root = str(root_path)

    base = (args.base or os.environ.get('M16_BASE_SHA') or '').strip()
    if not base:
        print('Explicit --base <sha> or M16_BASE_SHA is required.', file=sys.stderr)
        return 2

    with open(args.records_path, encoding='utf-8') as f:
        records = json.load(f)
    by_log = {}
    for r in records:
        ref = r['boundedLogRef']
        if ref in by_log:
            raise ValueError('Duplicate M16 command receipt reference')
        r['logDigest'] = sha(os.path.join(root, ref))
        r.setdefault('status', 'PASS' if r['exitCode'] == 0 else 'FAIL')
        by_log[ref] = r

    vpath_full = os.path.join(root, VPATH)
    with open(vpath_full, encoding='utf-8') as f:
        doc = json.load(f)
    assert doc['baseSha'] == base, f"baseSha mismatch: expected {base}, found {doc.get('baseSha')}"
    swapped = 0
    unmatched = set(by_log)
    for phase in doc['phases']:
        for i, cmd in enumerate(phase.get('commands', [])):
            ref = cmd['boundedLogRef']
            if ref in by_log:
                phase['commands'][i] = by_log[ref]
                unmatched.discard(ref)
                swapped += 1
    if unmatched:
        raise ValueError(f'{len(unmatched)} M16 receipt reference(s) do not match an existing command')
    print('swapped commands:', swapped)

    changed = git(root, 'diff', '--name-only', base).split('\n') + git(root, 'ls-files', '--others', '--exclude-standard').split('\n')
    doc['changedFiles'] = sorted({p for p in changed if p and os.path.exists(os.path.join(root, p))})
    doc['sourceLockDigest'] = sha(os.path.join(root, 'docs/implementation/v3/M16-source-lock.json'))
    assert doc['reviewerApproval'] is False
    assert all(f['enabled'] is False for f in doc['flags'])

    with open(vpath_full, 'w', encoding='utf-8') as f:
        f.write(json.dumps(doc, indent=2) + '\n')
    print('changedFiles:', len(doc['changedFiles']))
    print('sourceLockDigest:', doc['sourceLockDigest'])
    print('wrote', VPATH)
    return 0

if __name__ == '__main__':
    sys.exit(main())
