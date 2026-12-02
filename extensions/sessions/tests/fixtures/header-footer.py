"""Check header / footer handoff in Pi with a subfolder and a synthetic Codex OAuth grant."""
import base64
import json
import os
import subprocess
import sys
import time

from activity_fixture import HERE, pi_args, workspace
from kitty_portrait import PLACEMENT
from terminal_fixture import Terminal, has

TITLE = 'Diseño del encabezado fijo'
INITIAL_NAME = 'Sesión de prueba'
FOLDER = 'Borrador local'
DRAFT = 'Texto sin enviar'
QUOTA = 'Codex últ. 5h 64% · 7d 28%'
TOGGLE, ESC = b'\x1ba', b'\x1b'

with workspace() as (root, profile):
    folder = root/FOLDER
    folder.mkdir()
    subprocess.run(['git', 'init', '-qb', 'diseño'], cwd=root, check=True)
    trace = root/'requests'
    session = root/'chat.jsonl'
    clock = '2026-01-01T00:00:00.000Z'
    user = {'role': 'user', 'timestamp': 1, 'content': [{'type': 'text',
        'text': '\n'.join(f'Línea de prueba {i:02}' for i in range(1, 76))}]}
    records = [{'type':'session', 'version':3, 'id':'13333333-1111-4111-8111-111111111111', 'timestamp':clock, 'cwd':str(folder)},
        {'type':'message', 'id':'00000001', 'parentId':None, 'timestamp':clock, 'message':user}]
    session.write_text('\n'.join(map(json.dumps, records))+'\n')
    args = pi_args(*sys.argv[1:3], INITIAL_NAME)+['--extension', str(HERE/'speed.ts')]
    i = args.index('--no-session'); args[i:i+1] = ['--session',str(session)]
    args[args.index('--model')+1] = 'openai-codex/gpt-5.6-luna'
    args[args.index('--thinking')+1] = 'high'
    claims = {'https://api.openai.com/auth':{'chatgpt_account_id':'fixture'}}
    token = 'fixture.'+base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip('=')+'.fixture'
    credential = {'type':'oauth','access':token,'accountId':'fixture','refresh':'unused','expires':int(time.time()*1000)+3600000}
    auth = profile/'auth.json'
    auth.write_text(json.dumps({'openai-codex':credential}))
    env = {'HOME':str(root), 'TMPDIR':str(root), 'PATH':os.environ['PATH'], 'TERM':'xterm-256color','COLORTERM':'truecolor',
        'PI_OFFLINE':'1','PI_CODING_AGENT_DIR':str(profile),'PI_IMAGE_PROTOCOL':'kitty','CODEX_HOME':str(root/'no-codex'),
        'SS_FIXTURE_CODEX_AUTH':'Bearer '+token,'SS_SPEED_TRACE':str(trace),'HTTPS_PROXY':'http://127.0.0.1:1','HTTP_PROXY':'http://127.0.0.1:1'}
    t = Terminal(folder, env, 'surfaces', INITIAL_NAME, args)
    try:
        def wait(check, label):
            try:
                return t.wait(check, label)
            except AssertionError as error:
                msg = str(error).split('; last frame=',1)
                raise AssertionError(f'{msg[0]}; frame excerpt: {msg[-1][:600]}') from None

        def rows():
            return [json.loads(row) for row in trace.read_text().splitlines()] if trace.exists() else []

        def top(lines):
            return lines[0].strip()

        def footer(lines):
            return next((line for line in lines if line.startswith('Ctx ')), '')

        def docked(lines, value, draft):
            return (value == draft and top(lines) == f'━━━ {FOLDER}' and TITLE in lines[1] and '×' in lines[1] and
                has(lines,'diseño ↑') and has(lines,'Reinicio') and has(lines,'64%') and has(lines,'28%') and
                'gpt-5.6-luna · high' in footer(lines) and not has(lines,'Codex últ.'))

        def pose_aligned(lines):
            top_of_stela = next((i for i,line in enumerate(lines) if (m:=PLACEMENT.search(line)) and m[1]=='8' and m[2]=='4'),None)
            return top_of_stela is not None and lines[top_of_stela+3].startswith('Ctx ')

        t.size(120)
        wait(lambda l,d:top(l).startswith(f'━━━ {FOLDER} · Git diseño') and top(l).endswith(INITIAL_NAME) and
            has(l,'Línea de prueba 75') and footer(l) and not has(l,QUOTA),'fixed folder, branch and session before any quota read')
        assert rows() == []
        t.key(b'\x1b[1;5H')
        wait(lambda l,d: FOLDER in top(l) and has(l,'Press ctrl+o') and not has(l,'Línea de prueba 75'),
            'header stays fixed while scrolling to the unmodified startup banner')
        t.key(b'\x1b[1;5F')
        wait(lambda l,d: FOLDER in top(l) and has(l,'Línea de prueba 75'),'back to the end of the transcript')
        t.paste('/name '+TITLE); t.key(b'\r')
        wait(lambda l,d: top(l).endswith(TITLE) and not d,'the session name updates on rename')
        t.paste(DRAFT); t.key(TOGGLE)
        wait(lambda l,d:docked(l,d,DRAFT),'opening moves title, branch and quota to the Panel')
        assert rows() == [{'quota':True}]
        t.key(b'!')
        wait(lambda l,d:docked(l,d,DRAFT+'!'),'open Panel does not take the editor focus')
        t.key(TOGGLE)
        wait(lambda l,d:top(l).endswith(TITLE) and 'Git diseño' in top(l) and QUOTA in footer(l) and
            'gpt-5.6-luna · high' in footer(l) and pose_aligned(l) and not has(l,'Reinicio') and d==DRAFT+'!',
            'closing restores the borrowed fields and keeps the footer by Stela')
        assert rows() == [{'quota':True}]
        t.size(38)
        wait(lambda l,d:top(l)==f'━━━ {FOLDER} · Git diseño' and len(l[0])==38 and
            footer(l) and not has(l,'Codex últ.') and d==DRAFT+'!','narrow width keeps the folder, branch and base footer')
        t.key(TOGGLE)
        wait(lambda l,d:FOLDER not in top(l) and has(l,'Uso · Codex') and has(l,'64%') and not footer(l) and d==DRAFT+'!' and len(rows())==2,
            'the narrow Panel overlays the chat and shows the full quota')
        assert rows() == [{'quota':True}]*2
        t.key(ESC)
        wait(lambda l,d:FOLDER in top(l) and footer(l) and not has(l,'Uso · Codex') and d==DRAFT+'!','closing the modal restores the draft')
        t.size(120)
        wait(lambda l,d:QUOTA in footer(l) and pose_aligned(l) and d==DRAFT+'!','width restored without another read')
        auth.write_text(json.dumps({'openai-codex':{**credential,'access':token+'-rotated'}}))
        wait(lambda l,d:footer(l) and QUOTA not in footer(l) and d==DRAFT+'!', 'cached quota falls out after a local grant change')
        assert rows() == [{'quota':True}]*2 and not (root/'no-codex').exists()
    finally:
        t.close()
print('verified header, Panel and footer handoff at 120 and 38 columns with only two explicit quota reads')
