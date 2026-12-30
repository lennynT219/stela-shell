"""Local install and update with Pi's native selectors, isolated from the operator profile."""
import json
import os
import subprocess
import sys
from activity_fixture import HERE, pi_args, workspace
from terminal_fixture import Terminal, has

node, cli = sys.argv[1:3]
with workspace() as (root, profile):
    work, source = root/'work', root/'source'
    work.mkdir(); source.mkdir()
    current = root/'current.ssplugin'
    env = dict(HOME=str(root), PATH=os.environ['PATH'], TMPDIR=str(root), PI_CODING_AGENT_DIR=str(profile),
               TERM='xterm-256color', PI_OFFLINE='1')
    packer = HERE.parents[3]/'packaging/pack-plugin.mjs'
    (source/'main.mjs').write_text('throw Error("should not execute during review or activation");')
    def build(version):
        (source/'stela-plugin.json').write_text(json.dumps(dict(api=1,id='sample',publisher='Example',version=version,
            entry='main.mjs', tools=[dict(name='ss_sample_read',mode='query',label='Leer',description='Synthetic read.',
            parameters=dict(type='object', properties={},additionalProperties=False))])))
        pending=root/(version+'.ssplugin')
        subprocess.check_output([node,packer,source,pending],env=env,cwd=root)
        pending.replace(current)
    build('1.0.0')
    args=pi_args(node,cli,'Origin update')+['-e',str(HERE/'plugins-provider.ts'),'--ss-sessions-disabled']
    args[args.index('--model')+1]='plugin-fixture/local'
    args[args.index('--no-approve')]='--approve'
    t=Terminal(work,env,'origin','Origin update',args)
    registry=profile/'ss-plugins/registry.json'
    def wait(label): return t.wait(lambda lines,_:has(lines,label),label)
    def choose(offset,label): t.key(b'\x1b[B'*offset+b'\r');return wait(label)
    def submit(text,label): t.paste(text);t.key(b'\r');return wait(label)
    try:
        wait('Ctx ');t.size(38)
        submit('/ss-plugins','Instalar…');choose(0,'Instalar o actualizar un plugin');submit(str(current),'Instalar como tercero')
        choose(1,'Activar…');choose(0,'Autorizar código externo');choose(2,'Activo en esta carpeta')
        before=json.loads(registry.read_text())['items'][0]
        build('1.1.0');choose(0,'Revisar actualización');choose(0,'Activo en esta carpeta')
        assert json.loads(registry.read_text())['items'][0]==before
        choose(0,'Revisar actualización');choose(1,'sample 1.1.0 · Tercero')
        after=json.loads(registry.read_text())['items'][0]
        assert after['version']=='1.1.0' and after['preferences']==before['preferences'] and after['dataInstance']==before['instance']
        t.key(b'\x1b');wait('Instalados: 1');t.key(b'\x1b')
        t.wait(lambda lines,_: not has(lines,'Instalados: 1') and not has(lines,'Actualizar desde el origen'), 'editor')
        submit('/fixture-loadout','Loadout: on / true / true')
    finally:
        t.close()
