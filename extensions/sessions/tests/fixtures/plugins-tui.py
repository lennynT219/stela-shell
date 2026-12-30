"""Exercise Sessions via Pi's real TUI with a disposable profile and a local synthetic package."""
import json
import os
import sys
from contextlib import contextmanager
from activity_fixture import HERE, pi_args, workspace
from terminal_fixture import Terminal, has

with workspace() as (root, profile):
    work, other = root / 'project', root / 'other'
    work.mkdir(); other.mkdir()
    source = work / 'sample package'
    source.mkdir()
    (source/'stela-plugin.json').write_text(json.dumps(dict(api=1, id='sample', version='2.0.0', publisher='Example', entry='main.mjs',
        command='ss-sample', instructions='FIXTURE_PLUGIN_GUIDANCE', tools=[dict(name='ss_sample_read', mode='query', label='Consulta local',
        description='Return synthetic data.', parameters=dict(type='object', properties={}, additionalProperties=False))])))
    (source/'main.mjs').write_text('''import fs from 'node:fs';
const req = JSON.parse(fs.readFileSync(0,'utf8'));
if (req.config.unit !== 'synthetic') process.exit(3);
fs.appendFileSync(req.projectDir+'/executed', req.kind+'-'+req.phase+'\\n');
if (req.args === 'svg' && req.phase === 'preview') console.log(JSON.stringify({type:'review',summary:'Export demo.svg?',token:'abc'}));
else if (req.phase === 'apply' && req.token !== 'abc') process.exit(4);
else console.log(JSON.stringify({type:'result',text:'synthetic-ok-'+req.kind+'-'+req.phase}));''')
    log = work / 'executed'
    env = {'HOME':str(root), 'PI_CODING_AGENT_DIR':str(profile), 'TMPDIR':str(root), 'PATH':os.environ['PATH'],
           'TERM':'xterm-256color', 'PI_OFFLINE':'1', 'CODEX_HOME':str(root/'no-login')}
    @contextmanager
    def pi(folder=work, flags=(), trusted=True):
        args = pi_args(*sys.argv[1:3], 'Plugins') + ['-e', str(HERE/'plugins-provider.ts'), '--ss-sessions-disabled', *flags]
        args[args.index('--model')+1] = 'plugin-fixture/local'
        if trusted: args[args.index('--no-approve')] = '--approve'
        term = Terminal(folder, env, 'plugins', 'Plugins', args)
        try:
            term.wait(lambda l,d: has(l, 'Ctx '), 'editor ready')
            yield term
        finally:
            term.close()
    def wait(text):
        return t.wait(lambda l,d: has(l,text), text)
    def submit(s, response):
        t.paste(s); t.key(b'\r'); return wait(response)
    def choose(offset, response):
        t.key(b'\x1b[B' * offset + b'\r'); return wait(response)
    def plugin(state):
        submit('/ss-plugins', 'sample 2.0.0 · '+state)
        screen = choose(0, 'Desinstalar')
        assert has(screen, 'Autor declarado: Example')
    def leave_sheet():
        t.key(b'\x1b'); wait('Intro: ver acciones'); t.key(b'\x1b')
        t.wait(lambda lines,_: not has(lines,'Instalados:') and has(lines,'Ctx '), 'editor')
    def enable(scope):
        choose(0, 'Autorizar código externo')
        choose(scope, 'Activo en este chat' if scope == 1 else 'Activo en esta carpeta')
        leave_sheet()
    allow = ('--tools', 'read,bash,ss_sample_*')
    with pi(flags=allow) as t:
        submit('/fixture-stop-bash','Bash suspended')
        submit('Look one', 'Provider 1: false/false/false')
        submit('/ss-plugins','Instalar desde carpeta'); choose(1,'Carpeta del paquete local')
        submit(str(source), 'Instalar como tercero'); choose(1,'sample instalado e inactivo')
        assert not log.exists()
        wait('→ Activar…'); choose(2,'Configurar sample'); t.key(b'\x01\x0b')
        submit('{"unit":"synthetic"}', 'Guardar ajustes'); choose(1,'Ajustes guardados')
        wait('→ Activar…'); choose(0,'Autorizar código externo'); choose(0,'→ Activar…'); leave_sheet()
        submit('/fixture-loadout','Loadout: off / true / false')
        plugin('Inactivo'); enable(1)
        submit('/fixture-loadout','Loadout: on / true / false')
        assert not log.exists()
        submit('Run example', 'Provider 3: true/true/true')
        submit('/ss-sample','synthetic-ok-command-preview')
        submit('/ss-sample svg','Export demo.svg?'); choose(0,'Operación cancelada')
        submit('/ss-sample svg','Export demo.svg?'); choose(1,'synthetic-ok-command-apply')
        expected = 'tool-query\ncommand-preview\ncommand-preview\ncommand-preview\ncommand-apply\n'
        assert log.read_text() == expected
        plugin('Activo · sesión'); choose(4,'retirar el permiso'); choose(1,'→ Activar…'); leave_sheet()
        submit('Run example', 'Provider 4: false/false/false')
        submit('/ss-sample', 'Plugin inactivo. Usa /ss-plugins.')
        plugin('Inactivo'); enable(1)
        submit('/fixture-loadout','Loadout: on / true / false')
    with pi() as t:
        submit('/fixture-loadout','Loadout: off / true / true')
        plugin('Inactivo'); enable(2)
        submit('Look two', 'Provider 1: true/true/false')
    for folder, flags, trusted, expected_state in [(other, (), True, 'off / true / true'), (work, (), False, 'off / true / true'),
            (work, ('--exclude-tools','ss_sample_*'), True, 'off / true / true'), (work, ('--tools','read'), True, 'off / true / false'),
            (work, ('--tools','-ss_sample_read'), True, 'off / true / true'), (work, ('--no-tools',), True, 'off / false / false')]:
        with pi(folder,flags,trusted) as t:
            submit('/fixture-loadout', 'Loadout: '+expected_state)
    with pi(flags=allow) as t:
        submit('/fixture-stop-bash','Bash suspended'); submit('/fixture-loadout','Loadout: on / true / false')
        plugin('Activo · carpeta'); choose(3,'retirar el permiso'); choose(1,'→ Activar…'); leave_sheet()
        submit('/fixture-loadout','Loadout: off / true / false')
        submit('Run example', 'Provider 1: false/false/false')
    with pi() as t:
        submit('/fixture-loadout','Loadout: off / true / true')
        plugin('Inactivo'); choose(5,'Desinstalar sample'); choose(1,'Instalados: 0')
    assert not (other/'executed').exists() and log.read_text() == expected
    assert (source/'main.mjs').is_file()
    assert json.loads((profile/'ss-plugins'/'registry.json').read_text())['items'] == []
