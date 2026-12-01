"""Observe a held helper, the parent's settlement boundary and the actual continuation in Pi."""
import json
import os
import sys

from activity_fixture import HERE, pi_args, workspace
from kitty_portrait import tiles, without_images
from terminal_fixture import Terminal, has

FRAMES = json.load(sys.stdin)
DRAFT = 'sigo escribiendo'
ACTIVE = '1 tarea en curso'


def anchor(lines):
    foot, = [i for i, s in enumerate(lines) if without_images(s).strip().startswith('Ctx ')]
    return [(p.x, p.y-foot, p.cols, p.rows) for p in tiles(lines)]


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

            def see(target, draft, phase, text=(), *, absent=None, changes=1, ready=lambda: True):
                allowed, observed = set(FRAMES[mode][phase]), set()
                required = (text,) if isinstance(text, str) else text

                def match(lines, value):
                    if value != draft or not all(has(lines, item) for item in required) or (absent and has(lines, absent)) or not ready():
                        return False
                    signature = ':'.join(p.digest for p in tiles(lines))
                    if signature not in allowed:
                        return False
                    observed.add(signature)
                    return len(observed) >= changes

                return target.wait(match, f'{mode}: {phase}, {draft!r}, {text!r}')

            def peer_question(draft, phase):
                answer = root/'t2.json.answer'
                peer.paste('/fixture-question'); peer.key(b'\r')
                peer.wait(lambda ls, d: has(ls, 'Pregunta de prueba'), 'native question painted at the origin')
                see(t, draft, phase, 'Docs necesita'); assert not answer.exists()
                peer.key(b'\x1b')
                # Drain the origin's PTY during its repaint as well; the PNG can span several writes.
                peer.wait(lambda ls, d: answer.exists() and not has(ls, 'Pregunta de prueba'), 'cancelled at the origin')
                see(t, draft, phase, absent='Docs necesita')
                assert answer.read_text() == 'false'; answer.unlink()

            if mode == 'regular': t.size(64)
            rect = anchor(see(t, '', 'sleep', 'Ctx ', changes=2))
            if mode == 'fullscreen':
                peer = Terminal(root, env, 't2', 'Docs'); see(peer, '', 'sleep')
                t.key(b'B'); see(t, 'B', 'wake'); peer_question('B', 'calm'); assert not events()
                # F5 admits a helper without submitting the draft. The real parent tool then overlaps it.
                t.key(b'\x1b[15~'); see(t, 'B', 'calm', ACTIVE)
                t.paste('USY'); see(t, 'BUSY', 'calm'); t.key(b'\r'); see(t, '', 'think', 'fixture_hold')
                t.paste('yo redacto'); see(t, 'yo redacto', 'think', ACTIVE)
                t.key(b'\x15'); t.paste('/fixture-release'); t.key(b'\r')
            else:
                # Delegate via the model-facing tool; a later provider response must integrate the evidence.
                t.paste('consulta'); t.key(b'\r')
            # The low-level loop ended but the helper is still pending. There is no special wait gesture.
            see(t, '', 'think', ACTIVE, changes=2, ready=lambda: any(e['type'] == 'end' for e in events()))
            assert closures() == []
            t.paste(DRAFT); ls = see(t, DRAFT, 'think', ACTIVE)
            if mode == 'fullscreen':
                assert {'type':'tool','name':'fixture_hold','error':False} in events()
                t.click(ls, 'Ver actividad')
                ls = t.wait(lambda ls, d: d == DRAFT and has(ls, 'Subagentes · 1 lanzado') and has(ls, 'Cerrar'), 'open Panel while waiting')
                t.click(ls, 'Cerrar'); see(t, DRAFT, 'think', ACTIVE)
                peer_question(DRAFT, 'think'); see(t, DRAFT, 'think', ACTIVE)
            assert closures() == []
            t.key(b'\x1b[17~')  # Release only the helper in this workspace.
            delivered = ('fixture evidence', 'INTEGRATED') if mode == 'regular' else ('fixture evidence',)
            result = see(t, DRAFT, 'calm', delivered, absent=ACTIVE, ready=lambda: closures() == [False])
            assert anchor(result) == rect and sum(e['type'] == 'start' for e in events()) >= 2
            # The retained draft is a new, tool-free turn only when the person submits it.
            boundary = len(events()); t.key(b'\r')
            see(t, '', 'sleep', changes=2, ready=lambda: closures() == [False, False])
            follow_up = events()[boundary:]
            assert any(e['type'] == 'start' for e in follow_up) and not any(e['type'] in ('tool', 'tool-start') for e in follow_up)
        finally:
            if peer: peer.close()
            t.close()


check('fullscreen'); check('regular'); print('Verified helper wait in both layouts')
