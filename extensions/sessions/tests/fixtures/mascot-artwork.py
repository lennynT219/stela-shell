"""Authoring regression: compare decoded pixels, not a particular PNG compressor's output."""
import base64
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
from xml.etree import ElementTree as ET


def unavailable(reason):
    print(reason, file=sys.stderr)
    raise SystemExit(77)


try:
    from PIL import Image
except ModuleNotFoundError as e:
    if e.name != 'PIL':
        raise
    unavailable('Pillow not installed')
if not hasattr(Image, 'Resampling') or not shutil.which('rsvg-convert'):
    unavailable('Requires Pillow with Image.Resampling and rsvg-convert')

art = Path(__file__).resolve().parents[4] / 'media/images/stela-luz-de-sonda.svg'
svg = ET.parse(art).getroot(); svg.set('viewBox', '6 6 244 244')
raster = subprocess.check_output(['rsvg-convert', '-w', '576', '-h', '576'], input=ET.tostring(svg))
with Image.open(io.BytesIO(raster)) as rendered:
    expected = rendered.convert('RGBA').resize((144, 144), Image.Resampling.BOX)
# The four regular-mode images are crops, not extra poses. Check against the same original.
regions = [expected, *(expected.crop((0, y, 144, y + 36)) for y in range(0, 144, 36))]
encoded = json.load(sys.stdin)
assert len(encoded) == len(regions)
for data, region in zip(encoded, regions):
    with Image.open(io.BytesIO(base64.b64decode(data, validate=True))) as actual:
        assert (actual.format, actual.mode, actual.size) == ('PNG', 'RGBA', region.size)
        assert actual.tobytes() == region.tobytes(), 'embedded artwork differs from the still SVG'
