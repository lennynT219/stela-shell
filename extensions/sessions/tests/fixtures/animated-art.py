"""Independent pixel oracles for the terminal frames. Read authoritative SVGs, not the generated tile bank."""
import base64
from copy import deepcopy
import io
import json
from pathlib import Path
from shutil import which
import subprocess
import sys
from xml.etree import ElementTree as ET

try:
    from PIL import Image, ImageChops
except ImportError:
    sys.exit(77)
if not which('rsvg-convert'): sys.exit(77)
images = Path(__file__).resolve().parents[4] / 'media/images'
source = ET.parse(images/'stela-luz-de-sonda.svg').getroot()
sleep = ET.parse(images/'estudios-stela/gestos-base/01-reposo.svg').getroot()
wake = ET.parse(images/'estudios-stela/gestos-base/02-despertar.svg').getroot()
ns = '{http://www.w3.org/2000/svg}'
def by_id(root, name): return next(x for x in root.iter() if x.get('id') == name)
def raster(svg):
    svg.set('viewBox', '6 6 244 244')
    data = subprocess.check_output(['rsvg-convert','-w','576','-h','576'],input=ET.tostring(svg))
    return Image.open(io.BytesIO(data)).convert('RGBA').resize((144,144), Image.Resampling.BOX)
def decode(s):
    with Image.open(io.BytesIO(base64.b64decode(s, validate=True))) as im:
        assert (im.format, im.mode) == ('PNG', 'RGBA'), (im.format, im.mode)
        return im.copy()
def eyes(im):  # strip away the sky; all masks are anchored to the same physical face
    return {i for i,(r,g,b,a) in enumerate(im.crop((42,51,102,95)).getdata()) if b > 209 and g > 128 and b-r > 65 and a == 255}
def glyph(im):
    return frozenset(i for i,(r,g,b,a) in enumerate(im.resize((72,72),Image.Resampling.BOX).getdata()) if b > 209 and g > 128 and b-r > 65 and a == 255)

golds = [(222,160,20,255),(254,201,10,255),(255,227,103,255)]
def gold(im): return {i for i,p in enumerate(im.getdata()) if p in golds}
plate_masks = {}
def angle(im, degrees):
    if degrees not in plate_masks:
        svg = deepcopy(source)
        for node in list(svg):
            if node.tag != ns+'defs': svg.remove(node)
        ET.SubElement(svg,ns+'use',{'href':'#stela-corona','transform':f'rotate({degrees} 128 128)'})
        # Avoid one antialiased boundary pixel where the gold covers the sky rather than transparency.
        ref = raster(svg); plate_masks[degrees] = gold(ref)
    ref = plate_masks[degrees]; actual = gold(im)
    assert len(ref ^ actual) < .005 * len(ref), ('plate angle', degrees, len(ref ^ actual))

closed = deepcopy(sleep); closed.remove(by_id(closed,'sueno')); sleeping = raster(closed)
calm = raster(source); calm_checked = False; studies = {}; tools = {}; common = {}; broad = set()
for line in sys.stdin:
    stage,k,t,full,bands = json.loads(line)
    im=decode(full); assert im.size==(144,144)
    assert len(bands) == 4, (stage,k,t,len(bands))
    for i,s in enumerate(bands):
        bit=decode(s); assert bit.size==(144,36) and im.crop((0,i*36,144,(i+1)*36)).tobytes()==bit.tobytes(), (stage,k,t,i)
    if stage == 'sleep':
        assert im.crop((0,36,144,144)).tobytes()==sleeping.crop((0,36,144,144)).tobytes()
        delta=ImageChops.difference(im,sleeping).getbbox(alpha_only=False)
        if t==0: assert delta is None
        if delta: assert delta[0]>=96 and delta[3]<=36
        if t in (800,1200,1800): studies['z'+str(t)]=delta[2]
    elif stage == 'wake':
        if t in (150,1100,2110):
            # Use the poses at the explicitly selected key times in the two approved eye paths.
            svg=deepcopy(wake)
            for id,idx in [('parpado-izq',{150:1,1100:3,2110:5}[t]),('parpado-der',{150:0,1100:2,2110:4}[t])]:
                eye=by_id(svg,id); anim=eye.find(ns+'animate'); eye.set('d',anim.get('values').split(';')[idx].strip()); eye.remove(anim)
            assert eyes(im)==eyes(raster(svg)), ('wake eyes',t)
        if t in (150,1100,1960,2050): angle(im,{150:0,1100:0,1960:-7,2050:10}[t])
        if t==1100: assert len(eyes(im))>1.8*len(eyes(calm))
    elif stage=='think':
        if t in (0,500,1500): angle(im,{0:0,500:8,1500:-8}[t])
        if t==0: studies['focus']=eyes(im); assert 0 < len(eyes(im)) < .7*len(eyes(calm))
        assert eyes(im)==studies['focus']
    elif stage=='tool':
        angle(im, t*18); sign=glyph(im); full_sign=eyes(im)
        if t==0:
            assert sign and sign not in broad and full_sign; broad.add(sign); tools[k]=(sign,full_sign)
            assert (241,210,157,255) not in im.getdata(), (k,'unexpected honey pixel')
            assert all(8 <= i % 60 < 52 for i in full_sign), (k,'blue pixel outside 72x72 glyph box')
        assert (sign,full_sign)==tools[k], (k,t,'glyph changed during rotation')
        # Away from the instrument all 23 tools show the exact same sky, shadows and plates for this phase.
        ref=common.setdefault(t,im)
        if ref is not im:
            box=ImageChops.difference(ref,im).getbbox(alpha_only=False)
            assert box is not None and box[0]>=50 and box[1]>=50 and box[2]<=94 and box[3]<=94, (k,t,box)
    else:
        assert stage=='calm' and not calm_checked, stage
        assert im.tobytes()==calm.tobytes(), 'embedded calm portrait differs from the still SVG'
        calm_checked = True
assert calm_checked, 'missing calm portrait'
assert len(tools)==23 and len(common)==20
assert studies['z800']<studies['z1200']<studies['z1800'],studies
print('Verified study key poses, 20 plate angles, 23 fixed eye-blue glyphs, full PNGs and matching row crops')
