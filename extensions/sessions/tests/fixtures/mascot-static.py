"""Exercise the static Panel button in a disposable Pi chat with an offline provider."""
import json
import os
import sys

from activity_fixture import HERE, pi_args, workspace
from draft_rows import draft_row_start
from kitty_portrait import PLACEMENT, tiles, without_images
from terminal_fixture import Terminal, has

EXPECTED = json.loads(os.environ['SS_FIXTURE_PORTRAIT'])
WIDTH = 64


def check(mode, scenario):
    with workspace() as (root, profile):
        env = {'PATH': os.environ['PATH'], 'HOME': str(root), 'TMPDIR': str(root), 'TERM': 'xterm-256color',
               'PI_CODING_AGENT_DIR': str(profile), 'PI_OFFLINE': '1', 'PI_IMAGE_PROTOCOL': 'kitty'}
        args = pi_args(*sys.argv[1:3], 'Static') + ['-e', str(HERE/'mascot-events.ts')]
        args[args.index('fullscreen')] = mode
        if scenario == 'text':
            (profile/'settings.json').write_text('{"editorPaddingX":0}')
            args.extend(['-e', str(HERE/'mascot-work-stream.ts')]); args[args.index('ss-fixture/deterministic')] = 'ss-work-fixture/text'
        elif scenario == 'abort':
            env['SS_SESSION_FIXTURE_ROLE'] = 'receiver'
            args.extend(['-e', str(HERE/'provider.ts'), '--tools', 'fixture_hold']); args[args.index('ss-fixture/deterministic')] = 'ss-session-fixture/deterministic'
        else:
            # The deterministic provider delegates against this nonexistent file, so the tool returns an error.
            assert scenario == 'tool-error' and not (root/'source.txt').exists()
        t = Terminal(root, env, 't1', 'Static', args)
        try:
            t.size(WIDTH)

            def events():
                journal = root/'t1.json.events'
                return [json.loads(s) for s in journal.read_text().splitlines()] if journal.exists() else []

            def see(draft, *, rows=None, text='', settled=None):
                expected_rows = draft.splitlines() if rows is None else rows
                def ready(lines, value):
                    # F8 reads the live draft and Pi's last painted screen. They can be one repaint apart.
                    visible = [without_images(s).strip() for s in lines]
                    if value != draft or (expected_rows and draft_row_start(lines, expected_rows) is None) or (text and not has(visible, text)):
                        return False
                    if settled is not None and [e for e in events() if e['type'] == 'settled'] != [{'type':'settled', 'aborted':settled}]:
                        return False
                    return any(PLACEMENT.search(s) for s in lines) and has(visible, 'Ctx ')
                lines = t.wait(ready, f'{mode}: full portrait, draft {draft!r}, {text!r}')
                portrait = tiles(lines, EXPECTED)
                stripped = [without_images(s) for s in lines]
                foot, = [i for i, s in enumerate(stripped) if s.strip().startswith('Ctx ')]
                x = WIDTH - 1 - 8
                expected_places = ([(x, y, 8, 1) for y in range(foot - 3, foot + 1)] if mode == 'regular'
                                   else [(x, foot - 3, 8, 4)])
                assert [(p.x, p.y, p.cols, p.rows) for p in portrait] == expected_places, 'placement relative to the footer changed'
                assert all(len(stripped[p.y]) == WIDTH for p in portrait)
                return tuple(p.image_id for p in portrait), foot

            ids, _ = see('')
            if scenario != 'text':
                prompt = 'BUSY' if scenario == 'abort' else 'consulta'
                t.paste(prompt); see(prompt); t.key(b'\r')
                if scenario == 'abort':
                    t.wait(lambda ls,d: not d and has(ls, 'fixture_hold') and {'type':'tool-start','name':'fixture_hold'} in events()
                           and tiles(ls, EXPECTED), 'held tool is executing before Esc')
                    t.key(b'\x1b')
                assert see('', settled=(scenario == 'abort'))[0] == ids
                if scenario == 'tool-error':
                    assert {'type':'tool','name':'ss_tasks_delegate','error':True} in events()
                return

            t.key(b'\x1b[D'); assert see('')[0] == ids
            t.key(b'L'); assert see('L')[0] == ids and not events()
            t.paste('uz'); _, foot = see('Luz')
            if mode == 'fullscreen':
                for end in ('M', 'm'):
                    t.key(f'\x1b[<0;{WIDTH - 4};{foot + 1}{end}'.encode())
                t.wait(lambda ls, draft: draft == 'Luz' and has(ls, 'Panel · [Cerrar]'), 'exposed click beside footer')
                t.key(b'\x1b'); assert see('Luz')[0] == ids
            dense = 'x' * (WIDTH - 3); t.paste('\n' + dense)
            # At 64 columns the 61-letter logical line wraps at 54 (9 reserved, 1 for the cursor).
            assert see('Luz\n' + dense, rows=['Luz', 'x' * 54, 'x' * 7])[0] == ids
            t.key(b'\x03'); see('')
            t.paste('Un turno local'); t.key(b'\r')
            assert see('', text='TEXTO_EN_CURSO')[0] == ids
            t.paste('siguiente borrador'); assert see('siguiente borrador', text='TEXTO_EN_CURSO')[0] == ids
            t.key(b'\x1bOR')  # F3 releases the offline provider, without submitting the draft.
            assert see('siguiente borrador', settled=False)[0] == ids
            assert not any(e['type'] in ('tool', 'tool-start') for e in events())
        finally:
            t.close()


check(*sys.argv[3:5]); print('Static portrait verified')
