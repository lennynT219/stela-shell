"""Check the footer and Stela placement in Pi with an isolated, prerecorded session."""
import json
import os
import sys

from activity_fixture import pi_args, workspace
from kitty_portrait import PLACEMENT, without_images
from terminal_fixture import Terminal

DRAFT = 'borrador intacto'
WIDE = 'Ctx 38% · US$0.42  │  deterministic · high'
NARROW = 'Ctx 38% · US$0.42 │ determinis… · high'

with workspace() as (root, profile):
    session = root/'usage.jsonl'
    # 12,160 / 32,000 tokens = 38%; 418,800 microdollars round to 42 cents.
    clock = '2026-01-01T00:00:00.000Z'
    entries = [
        {'type': 'session', 'version': 3, 'id': '13333333-1111-4111-8111-111111111111', 'timestamp': clock, 'cwd': str(root)},
        {'type': 'message', 'id': '00000001', 'parentId': None, 'timestamp': clock, 'message':
            {'role': 'user', 'content': [{'type': 'text', 'text': 'Example'}], 'timestamp': 1}},
        {'type': 'message', 'id': '00000002', 'parentId': '00000001', 'timestamp': clock, 'message':
            {'role': 'assistant', 'content': [{'type': 'text', 'text': 'Example reply'}], 'timestamp': 2, 'stopReason': 'stop',
             'model': 'deterministic', 'provider': 'ss-fixture', 'api': 'ss-fixture-api',
             'usage': {'input': 11800, 'output': 360, 'cacheRead': 0, 'cacheWrite': 0, 'totalTokens': 12160,
                       'cost': {'input': .354, 'output': .0648, 'cacheRead': 0, 'cacheWrite': 0, 'total': .4188}}}},
    ]
    session.write_text('\n'.join(map(json.dumps, entries))+'\n')
    args = pi_args(*sys.argv[1:3], 'Pie de prueba')
    i = args.index('--no-session'); args[i:i+1] = ['--session', str(session)]
    args[args.index('--thinking')+1] = 'high'
    env = {'PATH': os.environ['PATH'], 'HOME': str(root), 'TMPDIR': str(root), 'TERM': 'xterm-256color',
           'PI_OFFLINE': '1', 'PI_CODING_AGENT_DIR': str(profile), 'PI_IMAGE_PROTOCOL': 'kitty', 'SS_FIXTURE_REASONING': '1'}
    for mode in ('fullscreen', 'regular'):
        args[args.index('--tui-mode')+1] = mode
        t = Terminal(root, env, 'footer-'+mode, 'Pie de prueba', args)
        try:
            def frame(width, expected, draft, beside):
                def ready(lines, value):
                    rows = [without_images(s).strip() for s in lines]
                    footer = [y for y, s in enumerate(rows) if s == expected]
                    portraits = [(y, int(m[2])) for y, s in enumerate(lines) if (m := PLACEMENT.search(s)) and m[1] == '8']
                    if value != draft or len(footer) != 1 or not portraits:
                        return False
                    top = portraits[0][0]
                    placement = [(top, 4)] if mode == 'fullscreen' else [(top+i, 1) for i in range(4)]
                    return portraits == placement and footer[0] == top+(3 if beside else 4)
                t.size(width)
                t.wait(ready, f'{mode}/{width} columns: one footer with expected portrait placement')
            frame(84, WIDE, '', True)
            t.paste(DRAFT)
            frame(38, NARROW, DRAFT, False)
            frame(84, WIDE, DRAFT, True)
        finally:
            t.close()
        print(f'{mode}: verified 84/38 columns and return to wide footer with the same draft')
