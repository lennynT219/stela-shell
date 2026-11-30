"""Rendered Kitty evidence in both Pi TUIs. Real input/events and Codemode, only disposable tools/providers."""
import json
import os
import sys
from activity_fixture import HERE, pi_args, workspace
from draft_rows import draft_row_start
from kitty_portrait import tiles, without_images
from terminal_fixture import Terminal, has

mode, scenario = sys.argv[3:5]
keys = json.load(sys.stdin); width = 64; draft = 'x' * 61
sleep = set(keys['sleep'].values()); think = set(keys['think'].values()); calm = {keys['calm']}
with workspace() as (root, profile):
    (profile/'settings.json').write_text('{"editorPaddingX":0}')
    env={'PATH':os.environ['PATH'],'HOME':str(root),'TMPDIR':str(root),'PI_OFFLINE':'1',
         'TERM':'xterm-256color','PI_CODING_AGENT_DIR':str(profile),'PI_IMAGE_PROTOCOL':'kitty'}
    args=pi_args(*sys.argv[1:3], 'Animated'); args[args.index('fullscreen')]=mode
    if scenario=='base':
        args[args.index('ss-fixture/deterministic')]='ss-work-fixture/text'
        args.extend(['-e',str(HERE/'mascot-work-stream.ts'),'-e',str(HERE/'animated-draft.ts'),'-e',str(HERE/'mascot-events.ts')])
    elif scenario=='helper':
        (root/'source.txt').write_text('synthetic evidence'); env['SS_TEST_TASK_DETAIL']='1'
        args.extend(['-e',str(HERE/'mascot-events.ts')])
    else:
        if scenario=='catalog': env['SS_FIXTURE_FACE_CATALOG']='1'
        args[args.index('ss-fixture/deterministic')]='ss-faces/faces'
        args+=['-e','builtin:codemode','-e',str(HERE/'tool-face-provider.ts'),'--tools',','.join('+'+n for n in keys['tools'])]
    t=Terminal(root,env,'animation','Animated',args); t.size(width)
    def ledger(suffix='faces'):
        log=root/('animation.json.'+suffix)
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
    def see(allowed, value='', *, changes=1, wait=None, status=None, message=None):
        witnessed=set()
        def ready(ls,logical):
            if logical!=value or not has(ls,'Ctx '): return False
            if value and draft_row_start(ls,['x'*54,'x'*7] if value==draft else value.splitlines()) is None: return False
            if wait and {'wait':wait} not in ledger(): return False
            if status is not None and {'settled':status} not in ledger(): return False
            if message and not has(ls,message): return False
            marks=tiles(ls); signature=':'.join(m.digest for m in marks)
            if signature not in allowed: return False
            if mode=='regular':
                assert [(p.x,p.y,p.cols,p.rows) for p in marks]==[(width-9,marks[0].y+i,8,1) for i in range(4)]
            else:
                assert len(marks)==1 and (marks[0].x,marks[0].cols,marks[0].rows)==(width-9,8,4)
            foot=marks[-1].y+marks[-1].rows-1
            assert without_images(ls[foot]).strip().startswith('Ctx '),'portrait lost its footer anchor'
            witnessed.add(signature); return len(witnessed)>=changes
        return t.wait(ready,f'{mode}/{scenario}: {wait or message or "frame"} {value[:15]!r}, {changes} distinct')
    def step(): t.key(b'\x1bOR')
    def tool(name,value='',**conditions): return see(set(keys['tools'][name]),value,changes=2,**conditions)
    try:
        see(sleep,changes=2)
        if scenario=='base':
            t.key(b'\x1b[D'); see(sleep)
            # Pi's programmatic paste changes the draft, but does not impersonate the first human keystroke.
            t.key(b'\x1bOS'); ls=t.wait(lambda ls,d:d=='restaurado' and draft_row_start(ls,['restaurado']) is not None,'programmatic draft')
            assert ':'.join(p.digest for p in tiles(ls))==keys['calm']
            t.key(b'\x03'); see(sleep)
            t.key(b'\x1b[76u' if mode=='regular' else b'L'); see({keys['wake']['150']},'L')
            t.key(b'u'); see({keys['wake']['1100']},'Lu'); t.key(b'z')
            see({v for ms,v in keys['wake'].items() if 2100<=int(ms)<=2164},'Luz'); see(calm,'Luz')
            assert not ledger('events'), 'typing and waking do not submit'
            t.key(b'\x03'); see(sleep); t.paste('Texto local'); see({keys['wake']['150']},'Texto local')
            t.key(b'\r'); see(think,changes=3,message='TEXTO_EN_CURSO'); t.paste(draft)
            see(think,draft,changes=2); step(); see(calm,draft)
            assert {'type':'settled','aborted':False} in ledger('events')
            assert not any(e['type']=='tool-start' for e in ledger('events'))
            t.key(b'\x03'); see(sleep); t.key(b'\x1b[A')
            ls=t.wait(lambda ls,d:d=='Texto local' and draft_row_start(ls,['Texto local']) is not None,'previous input from history')
            assert ':'.join(p.digest for p in tiles(ls))==keys['calm'], 'recalling a draft is not typing its first character'
        elif scenario=='helper':
            # The parent's low-level run has ended; Stela must keep thinking through the real before-settle wait.
            t.paste('Consulta'); t.key(b'\r'); see(think,changes=3,message='1 tarea en curso')
            events=ledger('events'); assert {'type':'end'} in events and not any(e['type']=='settled' for e in events)
            t.paste(draft); see(think,draft,changes=2,message='1 tarea en curso')
            t.key(b'\x1b[17~'); see(calm,draft,message='INTEGRATED')
            events=ledger('events'); assert [e['aborted'] for e in events if e['type']=='settled']==[False]
            boundary=len(events); t.key(b'\r'); see(sleep,changes=2)
            later=ledger('events')[boundary:]; assert {'type':'settled','aborted':False} in later
            assert not any(e['type']=='tool-start' for e in later)
        elif scenario=='catalog':
            t.paste('Catálogo'); t.key(b'\r')
            for n in keys['tools']:
                tool(n,wait=n); step()
            see(sleep,status=False); log=ledger()
            assert [e['name'] for e in log if 'start' in e]==list(keys['tools'])
            assert [e for e in log if 'end' in e]==[{'end':f'catalog-{i}','error':True} for i in range(1,24)]
            assert (root/'sample.txt').read_text()=='synthetic reference'
        else:
            t.paste('Solape'); t.key(b'\r'); tool('ss_knowledge_list',wait='root-B'); t.paste(draft)
            active=tool('ss_knowledge_list',draft,wait='root-A')
            if mode=='fullscreen':
                p,=tiles(active)
                for phase in ('M','m'): t.key(f'\x1b[<0;{p.x+4};{p.y+p.rows}{phase}'.encode())
                t.wait(lambda ls,d:d==draft and has(ls,'Panel · [Cerrar]'),'active Panel button'); t.key(b'\x1b')
                tool('ss_knowledge_list',draft); assert not any('end' in e for e in ledger())
            step(); tool('ss_web_search',draft); step(); tool('codemode',draft,wait='outer-start')
            step(); tool('ss_memory_read',draft,wait='child-B'); step(); tool('ss_web_search',draft)
            step(); tool('codemode',draft,wait='outer-end'); step(); see(calm,draft,status=False)
            assert {'end':'first','error':True} in ledger()
            assert [e['name'] for e in ledger() if e.get('parent')=='script']==['ss_memory_read','ss_web_search']
            t.key(b'\r'); tool('ss_memory_read',wait='cancel'); t.key(b'\x1b'); see(sleep,status=True)
    finally: t.close()
print('Verified animated '+scenario+' in '+mode)
