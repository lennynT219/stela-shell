"""Exercise the editor and Panel focus with actual keystrokes in isolated Pi TUIs."""
import os
import sys

from activity_fixture import workspace, pi_args
from terminal_fixture import Terminal, has

TOGGLE, FOCUS, ESC, F5 = b'\x1ba', b'\x1bo', b'\x1b', b'\x1b[15~'
DRAFT = 'borrador reservado\nsegunda línea'


def check(mode, width):
    with workspace() as (root, profile):
        env = {'HOME': str(root), 'TMPDIR': str(root), 'PATH': os.environ['PATH'], 'TERM': 'xterm-256color',
               'PI_OFFLINE': '1', 'PI_CODING_AGENT_DIR': str(profile), 'PI_IMAGE_PROTOCOL': 'none'}
        args = pi_args(*sys.argv[1:3], 'Prueba de foco')
        args[args.index('--tui-mode') + 1] = mode
        t = Terminal(root, env, 'focus', 'Prueba de foco', args)
        try:
            t.size(width)
            def wait(label, draft, *, panel=False, words='', focused=False):
                def check_frame(lines, text):
                    return (text == draft and has(lines, 'Brain ✦') == panel and has(lines, '›En curso') == focused
                            and (not words or has(lines, words)))
                try:
                    return t.wait(check_frame, label)
                except AssertionError as error:
                    raise AssertionError(f'{mode}/{width}: {str(error).split("; last frame=", 1)[0]}') from None
            wait('ready', '', words='Ctx ')
            t.key(FOCUS); t.paste(DRAFT)
            wait('focus shortcut does not open a closed Panel', DRAFT, words='segunda línea')
            t.key(F5)
            if width >= 112:
                wait('active task in closed chat', DRAFT, words='1 tarea')
            t.key(TOGGLE)
            if width >= 112:
                wait('Alt+A opens without focusing the Panel', DRAFT, panel=True, words='En curso ✦ Revisión 1')
                t.key(b'x'); wait('typed character goes to the visible draft', DRAFT+'x', panel=True, words='segunda líneax')
                t.key(FOCUS); wait('Alt+O intentionally focuses the list', DRAFT+'x', panel=True, focused=True)
                t.key(b'\r'); wait('Enter opens the selected task, not the draft', DRAFT+'x', panel=False, words='Objetivo: Fixture 1')
                t.key(ESC); wait('Esc from details returns to the list first', DRAFT+'x', panel=True, focused=True)
                t.key(ESC); wait('Esc from the list restores editor focus', DRAFT+'x', panel=True)
                t.key(b'y'); wait('editor accepts more input while Panel stays open', DRAFT+'xy', panel=True, words='segunda líneaxy')
                t.key(FOCUS); wait('focus before explicitly closing the Panel', DRAFT+'xy', panel=True, focused=True)
                t.key(TOGGLE); wait('Alt+A closes even from the focused list', DRAFT+'xy', words='segunda líneaxy')
                t.key(b'z'); wait('closing returns keyboard input to the draft', DRAFT+'xyz', words='segunda líneaxyz')
            else:
                wait('narrow Panel still takes focus', DRAFT, panel=True, focused=True, words='En curso ✦ Revisión 1')
                t.key(b'x'); t.key(ESC)
                wait('Esc closes the narrow Panel without typing into the draft', DRAFT, words='segunda línea')
                t.key(b'y'); wait('typing resumes after the narrow Panel closes', DRAFT+'y', words='segunda líneay')
        finally:
            t.close()
    print(f'{mode}/{width}: focus and draft verified')


check('fullscreen', 120)
check('regular', 120)
check('fullscreen', 38)
