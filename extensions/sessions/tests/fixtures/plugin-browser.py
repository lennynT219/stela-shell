"""Exercise the live manager with an isolated registry and no plugin execution."""
import json
import os
import subprocess
import sys
from activity_fixture import HERE, pi_args, workspace
from terminal_fixture import Terminal, has

node, cli = sys.argv[1:3]
with workspace() as (root, profile):
    work = root / 'work'
    work.mkdir()
    env = dict(HOME=str(root), PATH=os.environ['PATH'], TMPDIR=str(root), PI_CODING_AGENT_DIR=str(profile),
               TERM='xterm-256color', PI_OFFLINE='1')
    for name in ['alpha', 'bravo', 'charlie']:
        source = root / name
        source.mkdir()
        (source / 'main.mjs').write_text('throw Error("must not execute");')
        (source / 'stela-plugin.json').write_text(json.dumps(dict(api=1, id=name, publisher='Lab '+name,
            version='1.0.0', entry='main.mjs', command='ss-'+name, tools=[])))
    subprocess.run([node, '--input-type=module', '-e', '''
      import {PluginStore} from './extensions/plugins/store.ts';
      import {inspect} from './extensions/plugins/package.ts';
      const store = new PluginStore(process.env.PI_CODING_AGENT_DIR, process.env.HOME+'/work');
      for (const id of ['alpha','bravo','charlie']) store.install(store.read(),inspect(process.env.HOME+'/'+id),'Tercero');
    '''], check=True, env=env, cwd=HERE.parents[3])
    registry = profile / 'ss-plugins/registry.json'
    before = registry.read_bytes()
    args = pi_args(node, cli, 'Browser') + ['--ss-sessions-disabled']
    args[args.index('--no-approve')] = '--approve'
    t = Terminal(work, env, 'browser', 'Browser', args)
    def wait(*labels):
        return t.wait(lambda lines, _: all(has(lines, s) for s in labels), ' / '.join(labels))
    try:
        wait('Ctx ')
        t.paste('/ss-plugins'); t.key(b'\r')
        wait('Instalados: 3', 'Autor declarado: Lab alpha')
        t.key(b'\x1b[B'); lines = wait('→ bravo', 'Autor declarado: Lab bravo')
        assert any('→ bravo' in line and ' │ ' in line for line in lines)
        t.key(b'ZZ'); wait('Sin coincidencias')
        t.key(b'\r'); t.key(b'\x1b'); wait('→ alpha')
        t.paste('LAB BRA'); wait('Buscar: LAB BRA', '→ bravo')
        t.key(b'\r'); wait('→ Activar…', 'Buscar: LAB BRA')
        t.size(38)
        lines = t.wait(lambda lines,_: has(lines,'→ Activar…') and not has(lines,'Buscar:'), 'compact sheet')
        assert has(lines, 'bravo 1.0.0')
        t.key(b'\x1b'); wait('Buscar: LAB BRA', '→ bravo')
        t.key(b'\x1b'); wait('→ bravo', 'alpha 1.0.0')
        t.key(b'\r'); wait('→ Activar…')
        (root / 'bravo').rename(root / 'unavailable')
        t.key(b'\x1b[B\r'); wait('No se pudo verificar', '→ Activar…')
        t.size(120); wait('Autor declarado: Lab bravo', '→ Activar…')
        t.key(b'\x1b'); wait('Intro: ver acciones', '→ bravo')
        t.key(b'\x1b'); t.wait(lambda lines,_: not has(lines,'Instalados: 3') and has(lines,'Ctx '), 'closed')
        assert registry.read_bytes() == before
    finally:
        t.close()
