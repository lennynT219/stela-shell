"""Kitty PNG evidence from Pi screen snapshots. Continuation packets occupy no text cells."""
import base64
import hashlib
import re
from typing import NamedTuple

PACKET = re.compile(r'\x1b_G([^;\x1b]*);([A-Za-z0-9+/=]*)\x1b\\')
PLACEMENT = re.compile(r'\x1b_Ga=T,[^;\x1b]*?\bc=(\d+),r=(\d+)(?=[,;])')


def without_images(line):
    return PACKET.sub('', line)


class Tile(NamedTuple):
    x: int
    y: int
    cols: int
    rows: int
    digest: str
    image_id: str


def tiles(lines, expected=None):
    """These editor fixtures contain at most one PNG transmission per screen row."""
    result = []
    for y, line in enumerate(lines):
        packets = list(PACKET.finditer(line))
        if not packets:
            continue
        head = dict(pair.split('=', 1) for pair in packets[0][1].split(','))
        assert head['a'] == 'T' and head['f'] == '100'
        if len(packets) == 1:
            assert head.get('m', '0') == '0', 'incomplete Kitty PNG'
        else:
            assert head.get('m') == '1' and packets[-1][1] == 'm=0'
            assert all(p[1] == 'm=1' for p in packets[1:-1])
            assert all(a.end() == b.start() for a, b in zip(packets, packets[1:]))
        png = base64.b64decode(''.join(p[2] for p in packets), validate=True)
        if (head['c'], head['r']) == ('2', '1'):  # Tool-card pictogram, not the editor portrait.
            continue
        result.append(Tile(packets[0].start(), y, int(head['c']), int(head['r']), hashlib.sha256(png).hexdigest(), head['i']))
    if expected is not None and result:
        hashes = [t.digest for t in result]
        assert hashes == (expected[:1] if len(result) == 1 else expected[1:]), 'wrong portrait or crop order'
        if len(result) > 1:
            a = result[0]
            assert [(t.x, t.y, t.cols, t.rows) for t in result] == [(a.x, a.y+i, a.cols, 1) for i in range(4)]
    return result
