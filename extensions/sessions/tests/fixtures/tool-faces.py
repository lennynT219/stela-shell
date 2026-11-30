"""Read Pi's actual Kitty packets at deterministic boundaries; no real Brain, web or image service."""
import json
import os
import sys

from activity_fixture import HERE, pi_args, workspace
from draft_rows import draft_row_start
from kitty_portrait import tiles
from terminal_fixture import Terminal, has

expected = json.loads(os.environ['SS_FIXTURE_FACES'])
mode = sys.argv[3]
regular, graphics, catalog = mode == 'regular', mode != 'text', mode == 'catalog'
width, draft = 64, 'x' * 61

with workspace() as (root, profile):
    (profile / 'settings.json').write_text('{"editorPaddingX":0}')
    env = {'PATH': os.environ['PATH'], 'HOME': str(root), 'TMPDIR': str(root), 'TERM': 'xterm-256color',
           'PI_OFFLINE': '1', 'PI_CODING_AGENT_DIR': str(profile), 'PI_IMAGE_PROTOCOL': 'kitty' if graphics else 'none'}
    args = pi_args(*sys.argv[1:3], 'Faces')
    args[args.index('fullscreen')] = 'regular' if regular else 'fullscreen'
    args[args.index('ss-fixture/deterministic')] = 'ss-faces/faces'
    names = [n for n in expected if n != 'calm']
    if catalog:
        env['SS_FIXTURE_FACE_CATALOG'] = '1'
    args += ['-e', 'builtin:codemode', '-e', str(HERE/'tool-face-provider.ts'), '--tools',
             ','.join('+' + n for n in names) if catalog else '+codemode,+ss_memory_read,+ss_web_search,+ss_knowledge_list']
    t = Terminal(root, env, 'icons', 'Faces', args); t.size(width)
    ledger = root/'icons.json.faces'

    def events():
        return [json.loads(line) for line in ledger.read_text().splitlines()] if ledger.exists() else []

    def see(face, value='', waits=(), settled=None):
        hashes = expected[face][1:] if regular else expected[face][:1]
        def ready(ls, logical):
            if logical != value or not has(ls, 'Ctx '):
                return False
            log = events()
            if not all({'wait': slot} in log for slot in waits) or (settled is not None and {'settled': settled} not in log):
                return False
            if value and draft_row_start(ls, ['x' * 54, 'x' * 7] if graphics else [draft]) is None:
                return False
            marks = tiles(ls)
            return [p.digest for p in marks] == hashes if graphics else not marks and has(ls, '[Panel]')
        lines = t.wait(ready, f'{mode} / {face} / {waits}')
        marks = tiles(lines)
        if graphics:
            assert [(p.x, p.cols, p.rows) for p in marks] == ([(width - 9, 8, 1)] * 4 if regular else [(width - 9, 8, 4)])
            if regular:
                assert [p.y for p in marks] == list(range(marks[0].y, marks[0].y + 4))
        return [p.image_id for p in marks]

    try:
        base_ids = see('calm'); t.paste('Iconos'); t.key(b'\r')
        def step(): t.key(b'\x1bOR')  # F3 releases exactly one fixture gate, not the agent.
        if catalog:
            for name in names:
                see(name, waits=(name,)); step()
            assert see('calm', settled=False) == base_ids
            log = events()
            assert [e['name'] for e in log if 'start' in e] == names
            assert [e for e in log if 'end' in e] == [{'end': f'catalog-{i}', 'error': True} for i in range(1, 24)]
            assert (root/'sample.txt').read_text() == 'synthetic reference'
        else:
            # Both independent executions are open; finishing the first (with an error) exposes the second.
            see('ss_knowledge_list', waits=('root-A', 'root-B')); t.paste(draft)
            see('ss_knowledge_list', draft, ('root-A', 'root-B'))
        if graphics and not catalog:
            if mode == 'fullscreen':
                active = t.wait(lambda ls, value: value == draft and [p.digest for p in tiles(ls)] == expected['ss_knowledge_list'][:1], 'active button')
                button, = tiles(active)
                for phase in ('M', 'm'):
                    t.key(f'\x1b[<0;{button.x + 4};{button.y + button.rows}{phase}'.encode())
                t.wait(lambda ls, value: value == draft and has(ls, 'Panel · [Cerrar]'), 'exposed click on an active face')
                t.key(b'\x1b'); see('ss_knowledge_list', draft)
                assert not any('end' in event for event in events()), 'using the Panel must not cancel or complete a call'
            step(); search_ids = see('ss_web_search', draft)
            step(); script_ids = see('codemode', draft, ('outer-start',))
            step(); see('ss_memory_read', draft, ('child-A', 'child-B'))
            step(); assert see('ss_web_search', draft) == search_ids
            step(); assert see('codemode', draft, ('outer-end',)) == script_ids
            step(); assert see('calm', draft, settled=False) == base_ids
            log = events()
            assert {'end': 'first', 'error': True} in log
            assert [e['name'] for e in log if e.get('parent') == 'script'] == ['ss_memory_read', 'ss_web_search']
            # The held draft wasn't sent by any icon transition. Explicit Enter starts the abort case.
            t.key(b'\r'); see('ss_memory_read', waits=('cancel',)); t.key(b'\x1b'); assert see('calm', settled=True) == base_ids
        elif not graphics:
            # The text control has no icon and reserves no additional draft columns, even during work.
            t.key(b'\x1b'); see('calm', draft, settled=True)
    finally:
        t.close()
print('Verified tool faces')
