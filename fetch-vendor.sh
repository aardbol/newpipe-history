#!/bin/sh
# Fetch pinned vendor libraries and verify their checksums.
# Needed only for rebuilding index.html or running the tests: index.html is a build output (gitignored),
# and the copy CI attaches to the release embed these libraries already.
set -eu
cd "$(dirname "$0")"
mkdir -p vendor

fetch() { # url file sha256
  curl -fsSL -o "vendor/$2" "$1"
  echo "$3  vendor/$2" | sha256sum -c -
}

fetch https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.13.0/sql-wasm.js \
  sql-wasm.js 694ca5b36aa3e6e71f417819d7df390b65343665fcfa5c69015ca33d93d291b3
fetch https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.13.0/sql-wasm.wasm \
  sql-wasm.wasm 0734155c83e493983d1f2ff5b09a4fab6e35a32e9449c7e4e545756439f62d73
fetch https://cdn.jsdelivr.net/npm/fflate@0.8.2/umd/index.js \
  fflate.js c3b34f2e9f5e74d4d7d64e01cac7a0c01954c6c406414d42185c7b53d6875ddf

echo "vendor files OK"
