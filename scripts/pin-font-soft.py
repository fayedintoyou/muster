# /// script
# requires-python = ">=3.10"
# dependencies = ["fonttools==4.69.1", "brotli==1.2.1"]
# ///
"""Pins Fraunces' SOFT axis at 100 for the app.

The app's CSS always asks for SOFT 100, and that axis is about half of the "full" font files from
@fontsource-variable/fraunces. This keeps opsz, wght and WONK and writes the three normal files (latin,
latin-ext, vietnamese) to src/app/fonts/, next to the @font-face rules in fraunces-soft.css.

Rerun after changing the package's version (the output is the same bytes for the same inputs):

    uv run scripts/pin-font-soft.py

Terms and privacy (policies.css) set no SOFT, so they draw at 0 and keep the package's own file.
"""

import sys
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

root = Path(__file__).resolve().parent.parent
source = root / "node_modules/@fontsource-variable/fraunces/files"
out = root / "src/app/fonts"

for subset in ("latin", "latin-ext", "vietnamese"):
    src = source / f"fraunces-{subset}-full-normal.woff2"
    # recalcTimestamp=False leaves the head table's modified date alone, so reruns match byte for byte.
    font = TTFont(src, recalcTimestamp=False)
    axes = {a.axisTag for a in font["fvar"].axes}
    if axes != {"SOFT", "WONK", "opsz", "wght"}:
        sys.exit(f"{src.name}: unexpected axes {sorted(axes)}")
    pinned = instancer.instantiateVariableFont(font, {"SOFT": 100}, inplace=False)
    pinned.flavor = "woff2"
    dest = out / f"fraunces-{subset}-soft100-normal.woff2"
    pinned.save(dest)
    print(f"{dest.relative_to(root)}: {dest.stat().st_size} bytes")
