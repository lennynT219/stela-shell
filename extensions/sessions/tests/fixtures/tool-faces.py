"""Read Pi's actual Kitty packets at deterministic boundaries; no real Brain, web or image service."""
import json
import os
import sys

from activity_fixture import HERE, pi_args, workspace
from draft_rows import draft_row_start
from kitty_portrait import tiles, without_images
from terminal_fixture import Terminal, has

expected = json.load(sys.stdin)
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
    names = list(expected['tools'])
    if catalog:
        env['SS_FIXTURE_FACE_CATALOG'] = '1'
    args += ['-e', 'builtin:codemode', '-e', str(HERE/'tool-face-provider.ts'), '--tools',
             ','.join('+' + n for n in names) if catalog else '+codemode,+ss_memory_read,+ss_web_search,+ss_knowledge_list']
    t = Terminal(root, env, 'icons', 'Faces', args); t.size(width)
    ledger = root/'icons.json.faces'

    def events():
        return [json.loads(line) for line in ledger.read_text().splitlines()] if ledger.exists() else []

    def see(face, value='', waits=(), settled=None, *, changes=1, ended=(), pending=()):
        allowed = set(expected['tools'].get(face, expected.get(face, [])))
        observed = set()

        def ready(ls, logical):
            if logical != value or not has(ls, 'Ctx '):
                return False
            log = events()
            if not all({'wait': slot} in log for slot in waits) or (settled is not None and {'settled': settled} not in log):
                return False
            ended_ids = {event['end'] for event in log if 'end' in event}
            if not set(ended) <= ended_ids or ended_ids.intersection(pending):
                return False
            if value and draft_row_start(ls, ['x' * 54, 'x' * 7] if graphics else [draft]) is None:
                return False
            marks = tiles(ls)
            if not graphics:
                return not marks and has(ls, '[Panel]')
            signature = ':'.join(p.digest for p in marks)
            if signature not in allowed:
                return False
            observed.add(signature)
            return len(observed) >= changes

        lines = t.wait(ready, f'{mode} / {face} / {waits}')
        if graphics:
            marks = tiles(lines)
            assert [(p.x, p.cols, p.rows) for p in marks] == ([(width - 9, 8, 1)] * 4 if regular else [(width - 9, 8, 4)])
            if regular:
                assert [p.y for p in marks] == list(range(marks[0].y, marks[0].y + 4))
            foot = marks[-1].y + marks[-1].rows - 1
            assert without_images(lines[foot]).strip().startswith('Ctx ')
        return lines

    try:
        see('sleep', changes=2); t.paste('Iconos'); t.key(b'\r')
        def step(): t.key(b'\x1bOR')  # F3 releases exactly one fixture gate, not the agent.
        if catalog:
            for name in names:
                see(name, waits=(name,), changes=2); step()
            see('sleep', settled=False, changes=2)
            log = events()
            assert [e['name'] for e in log if 'start' in e] == names
            assert [e for e in log if 'end' in e] == [{'end': f'catalog-{i}', 'error': True} for i in range(1, 24)]
            assert (root/'sample.txt').read_text() == 'synthetic reference'
        else:
            # While both independent calls are held, the second card already owns the face.
            see('ss_web_search', waits=('root-A', 'root-B'), pending=('first', 'second')); t.paste(draft)
            active = see('ss_web_search', draft, ('root-A', 'root-B'), pending=('first', 'second'))
            if graphics:
                if mode == 'fullscreen':
                    button, = tiles(active)
                    for phase in ('M', 'm'):
                        t.key(f'\x1b[<0;{button.x + 4};{button.y + button.rows}{phase}'.encode())
                    t.wait(lambda ls, value: value == draft and has(ls, 'Panel · [Cerrar]'), 'exposed click on an active face')
                    t.key(b'\x1b'); see('ss_web_search', draft, pending=('first', 'second'))
                    assert not any('end' in event for event in events()), 'using the Panel must not cancel or complete a call'
                step(); see('ss_web_search', draft, ended=('first',), pending=('second',))
                step(); see('codemode', draft, ('outer-start',), ended=('second',), changes=2)
                step(); see('codemode', draft, ('child-A', 'child-B'), pending=('script',), changes=2)
                children = [e for e in events() if e.get('parent') == 'script']
                assert [e['name'] for e in children] == ['ss_memory_read', 'ss_web_search']
                read, search = (e['start'] for e in children)
                step(); see('codemode', draft, ended=(read,), pending=(search, 'script'), changes=2)
                step(); see('codemode', draft, ('outer-end',), ended=(read, search), pending=('script',), changes=2)
                step(); see('calm', draft, settled=False, ended=('script',))
                assert {'end': 'first', 'error': True} in events()
                # The held draft wasn't sent by any icon transition. Explicit Enter starts the abort case.
                t.key(b'\r'); see('ss_memory_read', waits=('cancel',), changes=2)
                t.key(b'\x1b'); see('sleep', settled=True, changes=2)
            else:
                # The text control has no icon and reserves no additional draft columns, even during work.
                t.key(b'\x1b'); see('calm', draft, settled=True)
    finally:
        t.close()
print('Verified tool faces')
