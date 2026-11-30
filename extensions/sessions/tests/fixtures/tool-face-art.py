"""Compare compiled tool portraits to the *isolated* instrument paths from the HTML atlas."""
import base64
import io
import json
from pathlib import Path
import re
from shutil import which
import subprocess
import sys
from xml.etree import ElementTree as ET

try:
    from PIL import Image, ImageChops
except ImportError:
    sys.exit(77)
if not which('rsvg-convert'):
    sys.exit(77)

ns = '{http://www.w3.org/2000/svg}'
atlas = Path(__file__).resolve().parents[4] / 'media/images/estudios-stela/gestos-herramientas/atlas-23/comparar.html'
lib = ET.fromstring(re.search(r'<svg xmlns="http://www.w3.org/2000/svg"[^>]*class="biblioteca".*?</defs></svg>', atlas.read_text(encoding='utf8'), re.S)[0])
drawings = {s.get('id')[5:]: s for s in lib.iter(ns + 'symbol') if s.get('id', '').startswith('i-ss-')}
art = json.load(sys.stdin)
assert set(drawings) == set(art['faces'])


def rgba(value):
    with Image.open(io.BytesIO(base64.b64decode(value, validate=True))) as image:
        assert image.format == 'PNG' and image.mode == 'RGBA'
        return image.copy()


base = rgba(art['base'])
assert base.size == (144, 144)
honey = (241, 210, 157, 255)
masks = set()
for name, (full, inner1, inner2) in art['faces'].items():
    frame = rgba(full)
    assert frame.size == base.size and frame.getchannel('A').tobytes() == base.getchannel('A').tobytes(), name
    # Neither the silhouette, plates nor sky outside the instrument/eyes area may change.
    bounds = ImageChops.difference(frame.convert('RGB'), base.convert('RGB')).getbbox()
    assert bounds and bounds[0] >= 44 and bounds[1] >= 56 and bounds[2] <= 100 and bounds[3] <= 92, (name, bounds)
    for i, encoded in enumerate([art['bands'][0], inner1, inner2, art['bands'][3]]):
        band = rgba(encoded); assert band.size == (144, 36)
        assert band.tobytes() == frame.crop((0, i * 36, 144, (i + 1) * 36)).tobytes(), (name, i)

    # Independently position just this glyph, not its p-ss-* portrait. Use an opaque interior
    # mask so pixel rounding on the antialiased boundary isn't mistaken for another instrument.
    root = ET.Element(ns + 'svg', {'viewBox': '6 6 244 244', 'color': '#F1D29D'})
    ET.SubElement(root, ns + 'defs').append(drawings[name]); ET.SubElement(root, ns + 'use', {
        'href': '#i-ss-' + name, 'x': '101', 'y': '104', 'width': '54', 'height': '54'})
    data = subprocess.check_output(['rsvg-convert', '-w', '576', '-h', '576'], input=ET.tostring(root))
    with Image.open(io.BytesIO(data)) as ink:
        for size in (144, 72):
            alpha = ink.getchannel('A').resize((size, size), Image.Resampling.BOX)
            shown = frame if size == 144 else frame.resize((size, size), Image.Resampling.BOX)
            solid = {i for i, a in enumerate(alpha.tobytes()) if a == 255}
            matches = {i for i, pixel in enumerate(shown.getdata()) if pixel == honey}
            assert solid and solid <= matches, (name, size, len(solid - matches))
            assert all(alpha.tobytes()[i] > 245 for i in matches), (name, size, 'honey outside the glyph')
            if size == 72:
                mask = frozenset(matches); assert mask not in masks, (name, 'duplicate at display size'); masks.add(mask)
print('23 atlas glyphs and four-row portraits verified')
