#!/bin/sh
# TEST-ONLY disposable staging for M12 Python qualification (profile name as $1).
# Creates nothing outside $ROOT's parent, needs no root, installs nothing,
# changes no host runtime, production pin or flag. Fails closed on any mismatch.
# Usage: sh stage.sh <manifest.json> <manifest-sha256> <profile-id>
set -eu
MANIFEST=$1; MANIFEST_SHA=$2; PROFILE=$3
[ "$(sha256sum "$MANIFEST" | cut -c1-64)" = "$MANIFEST_SHA" ] || { echo "manifest digest mismatch" >&2; exit 2; }
ROOT=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["profiles"][sys.argv[2]]["root"])' "$MANIFEST" "$PROFILE")
case "$ROOT" in /var/tmp/m12-qual-debian13-20261107T144357Z*/root) ;; *) echo "unexpected root" >&2; exit 2;; esac
[ ! -e "$ROOT" ] || { echo "root exists; remove it explicitly first (disposable)" >&2; exit 2; }
STAGE=$(dirname "$ROOT"); mkdir -p "$STAGE/debs" "$ROOT"
python3 - "$MANIFEST" "$PROFILE" > "$STAGE/debs.list" <<'E'
import json,sys
for d in json.load(open(sys.argv[1]))["profiles"][sys.argv[2]]["debs"]: print(d["sha256"], d["url"])
E
while read -r sha url; do
  f="$STAGE/debs/$(basename "$url" | sed 's/%2B/+/g')"
  curl -fsSL --proto '=https' -o "$f" "$url"
  [ "$(sha256sum "$f" | cut -c1-64)" = "$sha" ] || { echo "deb digest mismatch: $f" >&2; exit 3; }
  dpkg-deb -x "$f" "$ROOT"
done < "$STAGE/debs.list"
python3 "$(dirname "$0")/treelist.py" "$ROOT" > "$STAGE/files.list"
WANT=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["profiles"][sys.argv[2]]["extractedFilesListSha256"])' "$MANIFEST" "$PROFILE")
[ "$(sha256sum "$STAGE/files.list" | cut -c1-64)" = "$WANT" ] || { echo "extracted tree mismatch" >&2; exit 4; }
echo "STAGED $PROFILE at $ROOT"
