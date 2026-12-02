"""Check the fixed session header against Pi's real viewport, with a synthetic transcript."""
import json
import os
import sys

from activity_fixture import pi_args, workspace
from terminal_fixture import Terminal, has

BRAND = '━━━ StelaShell'
TITLE = 'Diseño del encabezado de sesión'
RENAMED = 'Nueva sesión de revisión del encabezado'
DRAFT = 'borrador conservado'


def check(mode):
    with workspace() as (root, profile):
        session = root/'history.jsonl'
        clock = '2026-01-01T00:00:00.000Z'
        records = [{'type': 'session', 'version': 3, 'id': '13333333-1111-4111-8111-111111111111', 'timestamp': clock, 'cwd': str(root)}]
        content = {'role': 'user', 'timestamp': 1, 'content': [{'type': 'text', 'text': '\n'.join(f'Línea de ejemplo {i:02}' for i in range(1,61))}]}
        records.append({'type': 'message', 'id': '00000001', 'parentId': None, 'timestamp': clock, 'message': content})
        session.write_text('\n'.join(map(json.dumps, records))+'\n')
        args = pi_args(*sys.argv[1:3], TITLE)
        i = args.index('--no-session'); args[i:i+1] = ['--session', str(session)]
        args[args.index('--tui-mode')+1] = mode
        env = {'PATH': os.environ['PATH'], 'HOME': str(root), 'TMPDIR': str(root), 'TERM': 'xterm-256color',
               'COLORTERM': 'truecolor', 'PI_OFFLINE': '1', 'PI_CODING_AGENT_DIR': str(profile), 'PI_IMAGE_PROTOCOL': 'none'}
        t = Terminal(root, env, 'header', TITLE, args)
        try:
            def wait(check_frame, label):
                try:
                    return t.wait(check_frame, label)
                except AssertionError as error:
                    raise AssertionError(f'{mode}: {str(error).split("; last frame=", 1)[0]}; {t.log[-1000:]}') from None
            def top(lines, value):
                return bool(lines) and lines[0].startswith(BRAND) and lines[0].endswith(value) and sum(BRAND in s for s in lines) == 1
            t.size(120)
            wait(lambda l,d: has(l,'Ctx ') and has(l,'Línea de ejemplo 60') and (top(l,TITLE) if mode=='fullscreen' else not has(l,BRAND)), 'initial header and footer')
            if mode != 'fullscreen':
                return
            t.key(b'\x1b[1;5H')  # ctrl+home, Pi's native transcript action
            wait(lambda l,d: top(l,TITLE) and has(l,'Press ctrl+o') and not has(l,'Línea de ejemplo 60'), 'header stays fixed when scrolling to the native startup banner')
            t.key(b'\x1b[1;5F')
            wait(lambda l,d: top(l,TITLE) and has(l,'Línea de ejemplo 60'), 'header stays fixed when returning to the latest message')
            t.paste('/name '+RENAMED); t.key(b'\r')
            wait(lambda l,d: top(l,RENAMED) and d=='', 'renamed session updates the header with Panel closed')
            t.paste(DRAFT); t.key(b'\x1ba')
            wait(lambda l,d: top(l,RENAMED) and len(l)>1 and '×' in l[1] and has(l,'Brain ✦') and has(l,'Ctx ') and d==DRAFT, 'header stays full-width above the open Panel and chat')
            t.key(b'!')
            wait(lambda l,d: top(l,RENAMED) and has(l,'Brain ✦') and d==DRAFT+'!', 'typing still works with Panel open')
            t.key(b'\x1ba')
            wait(lambda l,d: top(l,RENAMED) and not has(l,'Brain ✦') and d==DRAFT+'!', 'closing Panel keeps the header and draft')
            t.size(38)
            wait(lambda l,d: top(l,'Nueva sesión de revi…') and len(l[0]) == 38 and has(l,'Ctx ') and d==DRAFT+'!', '38 columns abbreviate only the session name')
            t.key(b'\x1ba')
            wait(lambda l,d: not has(l,BRAND) and has(l,'Brain ✦') and d==DRAFT+'!', 'narrow modal keeps its own heading')
            t.key(b'\x1b')
            wait(lambda l,d: top(l,'Nueva sesión de revi…') and not has(l,'Brain ✦') and d==DRAFT+'!', 'return to the same header and draft')
            t.key(b'\x15')
            wait(lambda l,d: d=='', 'clear synthetic draft before reload')
            t.paste('/reload'); t.key(b'\r')
            wait(lambda l,d: top(l,'Nueva sesión de revi…') and has(l,'Ctx ') and has(l,'Reloaded keybindings') and d=='', 'one header after a real reload')
        finally:
            t.close()


check('fullscreen')
check('regular')
print('verified fixed header, scroll, rename, Panel and 38 columns; regular mode unchanged')
