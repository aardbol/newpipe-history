#!/usr/bin/env python3
"""Build the self-contained index.html from src/ + vendor/."""
import base64
import pathlib
import sys

root = pathlib.Path(__file__).parent
tpl = (root / "src/template.html").read_text()

parts = {
    "/*__STYLE__*/": (root / "src/style.css").read_text(),
    "/*__SQLJS__*/": (root / "vendor/sql-wasm.js").read_text(),
    "/*__FFLATE__*/": (root / "vendor/fflate.js").read_text(),
    "/*__CORE__*/": (root / "src/core.js").read_text(),
    "/*__APP__*/": (root / "src/app.js").read_text(),
    "__WASM_B64__": base64.b64encode((root / "vendor/sql-wasm.wasm").read_bytes()).decode(),
}

for marker, content in parts.items():
    if "</script" in content.lower() and marker != "__WASM_B64__":
        sys.exit(f"FATAL: {marker} contains </script — would break inlining")
    if marker not in tpl:
        sys.exit(f"FATAL: marker {marker} missing from template")
    tpl = tpl.replace(marker, content)

out = root / "index.html"
out.write_text(tpl)
print(f"wrote {out} ({out.stat().st_size / 1024:.0f} KiB)")