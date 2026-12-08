"""A disposable Pi checks its bound Project once, without loading Memory or prompting the model."""
import json
import os
from pathlib import Path
import sys

from activity_fixture import HERE, pi_args, workspace
from terminal_fixture import Terminal, has

BRAIN = str(Path(sys.argv[3]).resolve())
TITLE = 'Proyecto solar de prueba'
ID = '11111111-1111-4111-8111-111111111111'
PATH = '01-proyectos/ficha/Nombre.md'
DRAFT = 'borrador sin enviar'
TOGGLE = b'\x1ba'


def check(case, width, expected, calls_expected):
    with workspace() as (root, profile):
        vault = root/'vault'
        for area in ('00-limbo', '01-proyectos', '02-areas', '03-recursos', '04-archivo',
                     '99-sistema/plantillas', '99-sistema/documentacion'):
            (vault/area).mkdir(parents=True)
        config = root/'.config'/'brain'; config.mkdir(parents=True)
        (config/'config.toml').write_text('config_version = 1\nvault_path = '+json.dumps(str(vault))+'\n')
        marker = root/'.brain.toml'
        sheet = vault/PATH
        if case == 'bound':
            sheet.parent.mkdir(parents=True)
            marker.write_text(f'binding_version = 2\n[principal_project]\nproject_id = "{ID}"\nproject_path = "{PATH}"\nallow_write = false\n')
            sheet.write_text(f'---\nbrain_type: project\nbrain_version: 1\nbrain_id: {ID}\ntitle: {TITLE}\n---\nTexto privado sintético.\n', encoding='utf-8')
        def snapshot():
            return {p.relative_to(vault): p.read_bytes() if p.is_file() else None for p in vault.rglob('*')}, marker.read_bytes() if marker.exists() else None
        before = snapshot()
        calls = root/'calls'
        wrapper = root/'brain'
        wrapper.write_text(f'''#!/usr/bin/env python3
import json, subprocess, sys
from pathlib import Path
request = sys.stdin.buffer.read(); p = json.loads(request)
with Path({str(calls)!r}).open('a', encoding='utf-8') as f:
    print(sys.argv[1], p['operation'], file=f)
assert sys.argv[1:] == ['projects'] and p['operation'] == 'principal_title' and p['arguments'] == {{}}
if {case == 'unsupported'!r}:
    print(json.dumps(dict(protocol_version=1, request_id=p['request_id'], operation=p['operation'], result=dict(status='unsupported', message='fixture'))))
else:
    response = subprocess.run([{BRAIN!r}, 'projects'], input=request, capture_output=True)
    Path({str(root/'brain-reply')!r}).write_bytes(response.stdout + response.stderr)
    sys.stdout.buffer.write(response.stdout)
    raise SystemExit(response.returncode)
''')
        wrapper.chmod(0o700)
        env={'PATH':os.environ['PATH'], 'HOME':str(root), 'USERPROFILE':str(root), 'TMPDIR':str(root),
             'TERM':'xterm-256color', 'PI_OFFLINE':'1', 'PI_CODING_AGENT_DIR':str(profile),
             'PI_IMAGE_PROTOCOL':'none', 'BRAIN_BIN':str(wrapper)}
        args=pi_args(*sys.argv[1:3], 'Prueba Panel')
        if case != 'untrusted': args[args.index('--no-approve')]='--approve'
        args+=['-e', str(HERE.parents[2]/'knowledge/index.ts')]
        args+=['--exclude-tools', 'ss_knowledge_list'] if case == 'disabled' else ['--tools', '+ss_knowledge_list']
        t=Terminal(root, env, 'project', 'Prueba Panel', args)
        try:
            t.size(width)
            t.wait(lambda ls,d: has(ls,'[Panel]') and has(ls,'Ctx '), 'chat ready')
            assert not calls.exists(), 'Brain lookup ran before the first Panel open'
            t.paste(DRAFT); t.wait(lambda ls,d: d==DRAFT, 'draft ready')
            for _ in range(2):
                t.key(TOGGLE)
                try:
                    t.wait(lambda ls,d: has(ls,'Brain ✦ '+expected) and d==DRAFT and
                           (not calls_expected or calls.exists()), 'correct Project on first open and on reopen')
                except AssertionError as error:
                    reply = root/'brain-reply'
                    raise AssertionError(f'{case}: {str(error).split("; last frame=")[0]}; calls: '
                                         f'{calls.read_text() if calls.exists() else "none"}; reply: '
                                         f'{reply.read_text() if reply.exists() else "none"}; {t.log[-300:]}') from None
                # The lateral Panel leaves the editor focused, so Esc only closes the modal view.
                t.key(TOGGLE if width >= 112 else b'\x1b')
                t.wait(lambda ls,d: not has(ls,'Brain ✦') and has(ls,DRAFT) and d==DRAFT, 'closed without modifying the draft')
            if calls_expected: assert calls.read_text().splitlines() == ['projects principal_title']
            else: assert not calls.exists(), 'trust or tool restriction was bypassed'
            assert snapshot() == before
        finally: t.close()
    print(f'{case}: {width} columns, one scoped read at most')


check('bound', 38, TITLE, True)
check('unbound', 120, 'Sin proyecto', True)
check('unsupported', 38, 'Sin comprobar', True)
check('disabled', 38, 'Sin comprobar', False)
check('untrusted', 38, 'Sin comprobar', False)
