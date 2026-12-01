"""Exercise the animated Panel button in a disposable Pi chat with an offline provider."""
import json
import os
import sys

from activity_fixture import HERE, pi_args, workspace
from draft_rows import draft_row_start
from kitty_portrait import tiles, without_images
from terminal_fixture import Terminal, has

FRAMES = json.load(sys.stdin)
WIDTH = 64


def check(mode, scenario):
    with workspace() as (root, profile):
        env = {'PATH': os.environ['PATH'], 'HOME': str(root), 'TMPDIR': str(root), 'TERM': 'xterm-256color',
               'PI_CODING_AGENT_DIR': str(profile), 'PI_OFFLINE': '1', 'PI_IMAGE_PROTOCOL': 'kitty'}
        args = pi_args(*sys.argv[1:3], 'Portrait') + ['-e', str(HERE/'mascot-events.ts')]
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
        t = Terminal(root, env, 't1', 'Portrait', args)
        try:
            t.size(WIDTH)

            def events():
                journal = root/'t1.json.events'
                return [json.loads(s) for s in journal.read_text().splitlines()] if journal.exists() else []

            def see(draft, phase, *, rows=None, text='', settled=None, changes=1, executing=None):
                expected_rows = draft.splitlines() if rows is None else rows
                allowed = set(FRAMES[phase])
                observed = set()

                def ready(lines, value):
                    # F8 reads the live draft and Pi's last painted screen. Wait for both to agree.
                    visible = [without_images(s).strip() for s in lines]
                    if value != draft or (expected_rows and draft_row_start(lines, expected_rows) is None) or (text and not has(visible, text)):
                        return False
                    journal = events()
                    if settled is not None and [e for e in journal if e['type'] == 'settled'] != [{'type': 'settled', 'aborted': settled}]:
                        return False
                    if executing and {'type': 'tool-start', 'name': executing} not in journal:
                        return False
                    signature = ':'.join(p.digest for p in tiles(lines))
                    if signature not in allowed or not any(s.startswith('Ctx ') for s in visible):
                        return False
                    observed.add(signature)
                    return len(observed) >= changes

                lines = t.wait(ready, f'{mode}: {phase}, draft {draft!r}, {text!r}')
                portrait = tiles(lines)
                stripped = [without_images(s) for s in lines]
                foot, = [i for i, s in enumerate(stripped) if s.strip().startswith('Ctx ')]
                x = WIDTH - 1 - 8
                expected_places = ([(x, y, 8, 1) for y in range(foot - 3, foot + 1)] if mode == 'regular'
                                   else [(x, foot - 3, 8, 4)])
                assert [(p.x, p.y, p.cols, p.rows) for p in portrait] == expected_places, 'placement relative to the footer changed'
                assert all(len(stripped[p.y]) == WIDTH for p in portrait)
                return foot

            see('', 'sleep', changes=2)
            if scenario != 'text':
                prompt = 'BUSY' if scenario == 'abort' else 'consulta'
                t.paste(prompt); see(prompt, 'wake'); t.key(b'\r')
                if scenario == 'abort':
                    # The fixture's held tool has no pictogram; it must not borrow one.
                    see('', 'think', text='fixture_hold', executing='fixture_hold', changes=2)
                    t.key(b'\x1b')
                see('', 'sleep', settled=(scenario == 'abort'), changes=2)
                if scenario == 'tool-error':
                    assert {'type': 'tool', 'name': 'ss_tasks_delegate', 'error': True} in events()
                return

            t.key(b'\x1b[D'); see('', 'sleep')
            t.key(b'\x1b[76u' if mode == 'regular' else b'L'); see('L', 'wake')
            assert not events()
            t.paste('uz'); foot = see('Luz', 'calm')
            if mode == 'fullscreen':
                for end in ('M', 'm'):
                    t.key(f'\x1b[<0;{WIDTH - 4};{foot + 1}{end}'.encode())
                t.wait(lambda ls, draft: draft == 'Luz' and has(ls, 'Panel · [Cerrar]'), 'exposed click beside footer')
                t.key(b'\x1b'); see('Luz', 'calm')
            dense = 'x' * (WIDTH - 3); t.paste('\n' + dense)
            # At 64 columns the 61-letter logical line wraps at 54 (9 reserved, 1 for the cursor).
            see('Luz\n' + dense, 'calm', rows=['Luz', 'x' * 54, 'x' * 7])
            t.key(b'\x03'); see('', 'sleep')
            t.paste('Un turno local'); t.key(b'\r')
            see('', 'think', text='TEXTO_EN_CURSO', changes=2)
            t.paste('siguiente borrador'); see('siguiente borrador', 'think', text='TEXTO_EN_CURSO', changes=2)
            t.key(b'\x1bOR')  # F3 releases the offline provider, without submitting the draft.
            see('siguiente borrador', 'calm', settled=False)
            assert not any(e['type'] in ('tool', 'tool-start') for e in events())
        finally:
            t.close()


check(*sys.argv[3:5]); print('Panel portrait and settlement verified')
