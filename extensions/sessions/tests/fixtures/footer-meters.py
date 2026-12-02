"""Real Pi footer and Kitty placement with disposable profiles and a synthetic Codex quota."""
import base64
import json
import os
import re
import sys
import time

from activity_fixture import HERE, pi_args, workspace
from kitty_portrait import PLACEMENT, without_images
from terminal_fixture import Terminal, has

CLOCK = '2026-01-01T00:00:00.000Z'
DRAFT = 'borrador sin enviar'
CONTEXT = 'Ctx ███░░░░░ 38% · US$0.42  │  '
WINDOW = '  │  5h █████░░░ 64%'
SHORT_WINDOW = '  │  5h ███░ 64%'


def check(mode):
    with workspace() as (root, profile):
        codex = mode == 'fullscreen'
        model = 'gpt-5.6-luna' if codex else 'deterministic'
        provider, api = ('openai-codex', 'openai-codex-responses') if codex else ('ss-fixture', 'ss-fixture-api')
        # Pin the independently expected totals: 103,360/272,000 or 12,160/32,000
        # of the Pi 1.7 test models is 38%; 354,000 + 64,800 micro-USD rounds to 42 cents.
        input_tokens = 103000 if codex else 11800
        usage = {'input':input_tokens,'output':360,'cacheRead':0,'cacheWrite':0,'totalTokens':input_tokens+360,
                 'cost':{'input':.354,'output':.0648,'cacheRead':0,'cacheWrite':0,'total':.4188}}
        records = [
            {'type':'session','version':3,'id':'13333333-1111-4111-8111-111111111111','timestamp':CLOCK,'cwd':str(root)},
            {'type':'message','id':'00000001','parentId':None,'timestamp':CLOCK,'message':{'role':'user','timestamp':1,
                'content':[{'type':'text','text':'Synthetic context'}]}},
            {'type':'message','id':'00000002','parentId':'00000001','timestamp':CLOCK,'message':{'role':'assistant','timestamp':2,
                'content':[{'type':'text','text':'Synthetic reply'}],'stopReason':'stop','provider':provider,'api':api,'model':model,'usage':usage}},
        ]
        session = root/'chat.jsonl'
        session.write_text('\n'.join(map(json.dumps,records))+'\n')
        args = pi_args(*sys.argv[1:3],'Pie con barras')
        at=args.index('--no-session'); args[at:at+1]=['--session',str(session)]
        args[args.index('--tui-mode')+1]=mode
        args[args.index('--model')+1]=f'{provider}/{model}'
        args[args.index('--thinking')+1]='high'
        trace = root/'requests'
        env = {'HOME':str(root),'TMPDIR':str(root),'PATH':os.environ['PATH'],'TERM':'xterm-256color',
               'PI_OFFLINE':'1','PI_CODING_AGENT_DIR':str(profile),'PI_IMAGE_PROTOCOL':'kitty','SS_FIXTURE_REASONING':'1',
               'CODEX_HOME':str(root/'no-codex'),'HTTPS_PROXY':'http://127.0.0.1:1','HTTP_PROXY':'http://127.0.0.1:1'}
        if codex:
            args+=['--extension',str(HERE/'speed.ts')]
            claims={'https://api.openai.com/auth':{'chatgpt_account_id':'fixture'}}
            token='fixture.'+base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip('=')+'.fixture'
            env.update(COLORTERM='truecolor',SS_SPEED_TRACE=str(trace),SS_FIXTURE_CODEX_AUTH='Bearer '+token)
            (profile/'auth.json').write_text(json.dumps({'openai-codex':{'type':'oauth','access':token,'accountId':'fixture',
                'refresh':'unused','expires':int(time.time()*1000)+3600000}}))
        else:
            env['NO_COLOR']='1'

        terminal=Terminal(root,env,'bars-'+mode,'Pie con barras',args)
        try:
            def requests():
                return [json.loads(row) for row in trace.read_text().splitlines()] if trace.exists() else []

            def wait(check_frame,label):
                try:
                    return terminal.wait(check_frame,label)
                except AssertionError as error:
                    raise AssertionError(f'{mode}: {str(error).split("; last frame=",1)[0]}; {label}') from None

            def footer(lines):
                return [without_images(row).strip() for row in lines if without_images(row).strip().startswith('Ctx ')]

            def frame(width,expected,draft,beside):
                terminal.size(width)
                def ready(lines,text):
                    found=[i for i,row in enumerate(lines) if without_images(row).strip()==expected]
                    portraits=[(i,int(p[2])) for i,row in enumerate(lines) if (p:=PLACEMENT.search(row)) and p[1]=='8']
                    if text!=draft or len(found)!=1 or not portraits or footer(lines)!=[expected]:
                        return False
                    top=portraits[0][0]
                    placement=[(top,4)] if codex else [(top+i,1) for i in range(4)]
                    return portraits==placement and found[0]==top+(3 if beside else 4)
                wait(ready,f'{width} columns, expected footer: {expected}')

            base=CONTEXT+model+' · high'
            if codex:
                frame(120,base,'',True)
                assert requests()==[]
                terminal.paste('/ss-speed'); terminal.key(b'\r')
                wait(lambda l,d:has(l,'Mayor velocidad'),'synthetic Fast catalog')
                terminal.key(b'\x1b[B'); wait(lambda l,d:has(l,'→ Fast'),'choose Fast')
                terminal.key(b'\r'); base+=' · fast'
                frame(120,base,'',True)
                assert requests()==[{'catalog':True}]
                terminal.paste(DRAFT); terminal.key(b'\x1ba')
                wait(lambda l,d:d==DRAFT and has(l,'Reinicio') and has(l,'28%') and
                    any(re.search(r'5 h\s+64%',row) for row in l) and any(s.startswith(base) for s in footer(l)) and
                    all(' │  5h ' not in s for s in footer(l)), 'the open Panel shows both windows and the footer shows neither')
                assert requests()==[{'catalog':True},{'quota':True}]
                terminal.key(b'!'); wait(lambda l,d:d==DRAFT+'!' and has(l,'Reinicio'),'typing keeps the open Panel')
                terminal.key(b'\x1ba')
                frame(120,base+WINDOW,DRAFT+'!',True)
                frame(84,base+SHORT_WINDOW,DRAFT+'!',True)
                frame(38,'Ctx ██░░ 38%·US$0.42 │ gpt-…·high·fast',DRAFT+'!',False)
                frame(84,base+SHORT_WINDOW,DRAFT+'!',True)
                assert requests()==[{'catalog':True},{'quota':True}] and not (root/'no-codex').exists()
            else:
                frame(84,base,'',True)
                terminal.paste(DRAFT)
                frame(38,'Ctx ██░░ 38% · US$0.42 │ deter… · high',DRAFT,False)
                frame(84,base,DRAFT,True)
        finally:
            terminal.close()


check('fullscreen')
check('regular')
print('verified fullscreen and regular usage meters, quota shown only after reading it in the Panel')
