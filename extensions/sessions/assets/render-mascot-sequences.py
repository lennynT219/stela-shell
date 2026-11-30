"""Print the animated Panel art. Authoring only: sample the approved SVGs; Pi never runs a converter.

Each 144px still is an 8 × 8 grid of 18px RGBA tiles. All 23 tools share the moving plates;
only tiles that actually differ are stored. No runtime compositing of rotated SVGs or new library.
"""
import base64
from bisect import bisect_right
from copy import deepcopy
import io
import json
from pathlib import Path
import re
import subprocess
from xml.etree import ElementTree as ET
import zlib

from PIL import Image

IMAGES = Path(__file__).resolve().parents[3] / 'media/images'
BASE = IMAGES / 'estudios-stela/gestos-base'
ATLAS = IMAGES / 'estudios-stela/gestos-herramientas/atlas-23/comparar.html'
SVG = '{http://www.w3.org/2000/svg}'
NUM = re.compile(r'[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?')
SIZE, TILE, STEPS = 144, 18, 20  # 18° between stills; the solid tips fit the existing close framing.


def by_id(node, name):
    return next(x for x in node.iter() if x.get('id') == name)


def raster(svg):
    svg.set('viewBox', '6 6 244 244')  # exact framing and supersampling of Luz de sonda
    big = str(SIZE * 4)
    data = subprocess.check_output(['rsvg-convert', '-w', big, '-h', big], input=ET.tostring(svg))
    with Image.open(io.BytesIO(data)) as im:
        return im.convert('RGBA').resize((SIZE, SIZE), Image.Resampling.BOX)


def ease(f, spline):
    if f <= 0 or f >= 1:
        return max(0, min(1, f))
    x1, y1, x2, y2 = spline
    def cubic(t, a, b):
        return 3 * (1-t)**2 * t*a + 3*(1-t)*t*t*b + t**3
    lo, hi = 0., 1.
    for _ in range(24):
        t = (lo + hi) / 2
        if cubic(t, x1, x2) < f: lo = t
        else: hi = t
    return cubic((lo + hi) / 2, y1, y2)


def milliseconds(value):
    return float(value[:-2]) if value.endswith('ms') else float(value.removesuffix('s')) * 1000


def sample_smil(source, ms):
    """Resolve only the numeric paths, opacity and transforms actually used by these two studies."""
    svg = deepcopy(source)
    begins = {}
    for parent in svg.iter():
        for anim in list(parent):
            if anim.tag not in (SVG+'animate', SVG+'animateTransform'): continue
            start = anim.get('begin', '0s')
            start = begins[start[:-6]] if start.endswith('.begin') else milliseconds(start)
            if anim.get('id'): begins[anim.get('id')] = start
            t = max(0., min(1., (ms - start) / milliseconds(anim.attrib['dur'])))
            times = [float(x) for x in anim.attrib['keyTimes'].split(';')]
            i = max(0, min(len(times)-2, bisect_right(times, t)-1))
            f = (t-times[i]) / (times[i+1]-times[i]); values = anim.attrib['values'].strip().split(';')
            left, right = values[i].strip(), values[i+1].strip()
            if anim.get('calcMode') == 'spline':
                f = ease(f, map(float, anim.attrib['keySplines'].split(';')[i].split()))
            # Both paths have the same commands; interpolate matched coordinates, not a bounding box.
            if NUM.sub('#', left) != NUM.sub('#', right): raise ValueError('Incompatible SVG key shapes')
            nums = iter(float(n) for n in NUM.findall(right))
            value = NUM.sub(lambda m: f'{float(m[0]) * (1-f) + next(nums) * f:.6f}', left)
            if anim.tag == SVG+'animateTransform': value = f"{anim.attrib['type']}({value})"
            parent.set(anim.attrib['attributeName'], value); parent.remove(anim)
    return svg


def tool_scene():
    library = re.search(r'<svg\b[^>]*\bclass="biblioteca"[^>]*>.*?</defs></svg>', ATLAS.read_text(encoding='utf8'), re.S)
    defs = ET.fromstring(library[0]).find(SVG+'defs')
    body = by_id(defs, 'stela-cuerpo'); core = body.find(SVG+'g')
    # Rotate the clip, plates and their cast shadows. Undo that transform only on the textured sky.
    sky = ET.Element(SVG+'g')
    for x in list(core)[:2]: core.remove(x); sky.append(x)
    core.insert(0, sky)
    root = ET.Element(SVG+'svg', {'width':'256','height':'256','color':'#F1D29D'}); root.append(defs)
    pose = ET.SubElement(root, SVG+'use', {'width':'256','height':'256'})
    names = [s.get('id')[5:] for s in defs.findall(SVG+'symbol') if s.get('id','').startswith('p-ss-')]
    if len(names) != 23 or len(set(names)) != 23: raise ValueError('Expected 23 distinct atlas instruments')
    def still(symbol, angle):
        body.set('transform', f'rotate({angle:.6f} 128 128)'); sky.set('transform', f'rotate({-angle:.6f} 128 128)')
        pose.set('href', '#' + symbol)
        return raster(root)
    return names, still


def main():
    tiles, pictures = {}, {}
    def record(im):
        ids = []
        for y in range(0, SIZE, TILE):
            for x in range(0, SIZE, TILE):
                raw = im.crop((x, y, x+TILE, y+TILE)).tobytes()
                ids.append(tiles.setdefault(raw, len(tiles)))
        return pictures.setdefault(tuple(ids), len(pictures))

    def study(name, times):
        source = ET.parse(BASE / name).getroot(); steps = []
        for ms in sorted(set(times)):
            frame = record(raster(sample_smil(source, ms)))
            if not steps or steps[-1][1] != frame: steps.append([ms,frame])
        return steps

    sleep = study('01-reposo.svg', range(0,3200,100))
    wake = study('02-despertar.svg', [*range(0,2500,50),1960,1995,2050,2110,2128,2164,2206,2284,2290,2380])
    names, still = tool_scene()
    # 0 → +8 → −8 → 0, ease-in-out exactly as the interactive thinking study.
    think = []
    for ms in range(0,2000,125):
        lo, hi, a, b = (0,500,0,8) if ms<500 else (500,1500,8,-8) if ms<1500 else (1500,2000,-8,0)
        angle = a + (b-a)*ease((ms-lo)/(hi-lo), (.42,0,.58,1))
        think.append([ms, record(still('estado-pensar',angle))])
    # Phase zero uses the existing exact still tool PNG and its row crops.
    spin = {n: [record(still('p-ss-'+n, 360*i/STEPS)) for i in range(1,STEPS)] for n in names}
    print('// Generated by assets/render-mascot-sequences.py. Indices address the shared RGBA tile bank.')
    print('import type { Tool } from "../blocks/families.ts";')
    for key, value in [('SLEEP',sleep),('WAKE',wake),('THINK',think)]:
        print(f'export const {key}: readonly (readonly [number, number])[] = '+json.dumps(value)+';')
    print('export const SPIN: Record<Tool, readonly number[]> = {')
    for name, frames in spin.items(): print('  '+json.dumps(name)+': '+json.dumps(frames)+',')
    print('};\nexport const FRAMES: readonly (readonly number[])[] = [')
    for frame in pictures: print('  '+json.dumps(frame,separators=(',',':'))+',')
    print('];')
    print(f'export const TILE_COUNT = {len(tiles)};\nexport const TILE_DATA = [')
    data = base64.b64encode(zlib.compress(b''.join(tiles),9)).decode('ascii')
    for n in range(0,len(data),8192): print('  '+json.dumps(data[n:n+8192])+',')
    print('].join("");')


if __name__ == '__main__': main()
