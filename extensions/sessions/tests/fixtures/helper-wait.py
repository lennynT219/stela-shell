"""Observe a held helper, the parent's settlement boundary and the actual continuation in Pi."""
import json
import os
import sys

from activity_fixture import HERE, pi_args, workspace
from kitty_portrait import tiles, without_images
from terminal_fixture import Terminal, has

EXPECTED = json.loads(os.environ['SS_FIXTURE_PORTRAIT'])
DRAFT = 'sigo escribiendo'
ACTIVE = '1 tarea en curso'


def see(t, draft, text=None):
    return t.wait(lambda ls, d: d == draft and (not text or has(ls, text)) and tiles(ls, EXPECTED), f'{draft!r}, {text!r}')


def anchor(lines):
    foot, = [i for i, s in enumerate(lines) if without_images(s).strip().startswith('Ctx ')]
    return [(p.x, p.y-foot, p.cols, p.rows) for p in tiles(lines, EXPECTED)]


def check(mode):
    with workspace() as (root, profile):
        (root/'source.txt').write_text('synthetic evidence')
        env = {'PATH': os.environ['PATH'], 'HOME': str(root), 'TMPDIR': str(root), 'TERM': 'xterm-256color',
               'PI_CODING_AGENT_DIR': str(profile), 'PI_OFFLINE': '1', 'PI_IMAGE_PROTOCOL': 'kitty', 'SS_TEST_TASK_DETAIL': '1'}
        args = pi_args(*sys.argv[1:3], 'Stela') + ['-e', str(HERE/'mascot-events.ts')]
        args[args.index('fullscreen')] = mode
        if mode == 'fullscreen':
            args[args.index('ss-fixture/deterministic')] = 'ss-session-fixture/deterministic'
            args += ['-e', str(HERE/'provider.ts'), '--tools', 'read,fixture_hold']
            env['SS_SESSION_FIXTURE_ROLE'] = 'receiver'
        t = Terminal(root, env, 't1', 'Stela', args); peer = None
        try:
            def events():
                path = root/'t1.json.events'
                return [json.loads(s) for s in path.read_text().splitlines()] if path.exists() else []

            def closures():
                return [e['aborted'] for e in events() if e['type'] == 'settled']

            def peer_question(draft):
                answer = root/'t2.json.answer'
                peer.paste('/fixture-question'); peer.key(b'\r')
                peer.wait(lambda ls, d: has(ls, 'Pregunta de prueba'), 'native question painted at the origin')
                see(t, draft, 'Docs necesita'); assert not answer.exists()
                peer.key(b'\x1b')
                # Drain the origin's PTY during its repaint as well; the PNG can span several writes.
                peer.wait(lambda ls, d: answer.exists() and not has(ls, 'Pregunta de prueba'), 'cancelled at the origin')
                t.wait(lambda ls, d: d == draft and not has(ls, 'Docs necesita') and tiles(ls, EXPECTED),
                       'question withdrawn without consuming the draft')
                assert answer.read_text() == 'false'; answer.unlink()

            if mode == 'regular': t.size(64)
            rect = anchor(see(t, '', 'Ctx '))
            if mode == 'fullscreen':
                peer = Terminal(root, env, 't2', 'Docs'); see(peer, '')
                t.key(b'B'); see(t, 'B'); peer_question('B'); assert not events()
                # F5 admits a helper without submitting the draft. The real parent tool then overlaps it.
                t.key(b'\x1b[15~'); see(t, 'B', ACTIVE)
                t.paste('USY'); see(t, 'BUSY'); t.key(b'\r'); see(t, '', 'fixture_hold')
                t.paste('yo redacto'); see(t, 'yo redacto', ACTIVE)
                t.key(b'\x15'); t.paste('/fixture-release'); t.key(b'\r')
            else:
                # Delegate via the model-facing tool; a later provider response must integrate the evidence.
                t.paste('consulta'); t.key(b'\r')
            t.wait(lambda ls, d: not d and has(ls, ACTIVE) and any(e['type'] == 'end' for e in events()) and tiles(ls, EXPECTED),
                   'parent loop ended, but its helper is still pending')
            assert closures() == []
            t.paste(DRAFT); ls = see(t, DRAFT, ACTIVE)
            if mode == 'fullscreen':
                assert {'type':'tool','name':'fixture_hold','error':False} in events()
                t.click(ls, 'Ver actividad')
                ls = t.wait(lambda ls, d: d == DRAFT and has(ls, 'Subagentes · 1 lanzado') and has(ls, 'Cerrar'), 'open Panel while waiting')
                t.click(ls, 'Cerrar'); see(t, DRAFT, ACTIVE)
                peer_question(DRAFT); see(t, DRAFT, ACTIVE)
            assert closures() == []
            t.key(b'\x1b[17~')  # Release only the helper in this workspace.
            result = t.wait(lambda ls, d: d == DRAFT and not has(ls, ACTIVE) and has(ls, 'fixture evidence') and
                            (mode != 'regular' or has(ls, 'INTEGRATED')) and closures() == [False] and tiles(ls, EXPECTED),
                            'evidence delivered before one normal settlement')
            assert anchor(result) == rect and sum(e['type'] == 'start' for e in events()) >= 2
            # The retained draft is a new, tool-free turn only when the person submits it.
            boundary = len(events()); t.key(b'\r')
            t.wait(lambda ls, d: not d and closures() == [False, False] and tiles(ls, EXPECTED), 'second turn settled')
            follow_up = events()[boundary:]
            assert any(e['type'] == 'start' for e in follow_up) and not any(e['type'] in ('tool', 'tool-start') for e in follow_up)
        finally:
            if peer: peer.close()
            t.close()


check('fullscreen'); check('regular'); print('Verified helper wait in both layouts')
