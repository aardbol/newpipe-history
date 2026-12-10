#!/usr/bin/env python3
"""Stage the deployable site/ from index.html + src/ + vendor/.

Nothing is inlined any more: the page references its assets by relative path and
GitHub Pages serves them as-is, so the files a reader sees in DevTools are the
files in this repository.
"""
import pathlib
import re
import shutil
import sys

root = pathlib.Path(__file__).parent

# Everything the deployed site needs. Adding an asset to index.html without
# adding it here is a hard error below, never a silently missing file.
# vendor/sql-wasm.wasm belongs here even though no tag references it: src/app.js
# hands its path to sql.js at runtime, and test/site.test.js pins that contract.
ASSETS = [
    "index.html",
    "src/core.js", "src/app.js", "src/style.css",
    "vendor/sql-wasm.js", "vendor/sql-wasm.wasm", "vendor/fflate.js",
]

dest = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else root / "site"
# Staging wipes DEST first, so refuse any target that could take source with it:
# it must live inside the repo, must not be the repo root, and must not be a
# directory that holds a staged asset (`build.py src` used to delete src/).
dest, root_res = dest.resolve(), root.resolve()
if dest == root_res or root_res not in dest.parents:
    sys.exit(f"FATAL: refusing to stage into {dest} — DEST must be a directory inside {root_res}")
for asset in ASSETS:
    if dest in (root_res / asset).resolve().parents:
        sys.exit(f"FATAL: refusing to stage into {dest} — it holds {asset}, which is staged source")

for asset in ASSETS:
    if not (root / asset).is_file():
        sys.exit(f"FATAL: missing {asset} — run ./fetch-vendor.sh if it is a vendor library")

page = (root / "index.html").read_text()
# Asset references only. A root-absolute <a href> is a broken link; a
# root-absolute <link href> or <script src> is a blank page under a subpath base.
refs = [
    m for tag in re.findall(r"<(?:link|script|img)\b[^>]*?>", page, re.I)
    for m in re.findall(r'(?:href|src)="([^"]+)"', tag)
]

for ref in refs:
    if ref.startswith("/") or re.match(r"^[a-z]+:", ref, re.I) or ".." in ref:
        sys.exit(f"FATAL: {ref} must be a relative path — Pages serves this site under /newpipe-history/")
    if ref not in ASSETS:
        sys.exit(f"FATAL: {ref} is not a staged asset — add it to ASSETS in build.py")

if dest.exists():
    shutil.rmtree(dest)

total = 0
for asset in ASSETS:
    src, dst = root / asset, dest / asset
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)
    total += dst.stat().st_size

print(f"staged {len(ASSETS)} files -> {dest} ({total / 1024:.0f} KiB), "
      f"{len(refs)} asset reference(s) verified")
