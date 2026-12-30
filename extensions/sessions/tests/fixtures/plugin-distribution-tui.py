"""Offline Pi with a local index, a real packer, two synthetic releases and a disposable profile."""
import json
import os
import subprocess
import sys
from activity_fixture import HERE, pi_args, workspace
from terminal_fixture import Terminal, has

node, cli = sys.argv[1:3]
packer = HERE.parents[3] / 'packaging' / 'pack-plugin.mjs'
with workspace() as (root, profile):
    project, source = root / 'project', root / 'distribution'
    project.mkdir(); source.mkdir()
    catalog = root / 'catalog.json'
    env = {'HOME': str(root), 'PATH': os.environ['PATH'], 'TMPDIR': str(root), 'PI_CODING_AGENT_DIR': str(profile),
           'TERM': 'xterm-256color', 'PI_OFFLINE': '1', 'CODEX_HOME': str(root/'unused'), 'SS_PLUGINS_CATALOG': str(catalog)}
    releases = []
    for version in ('1.0.0', '1.2.0'):
        args = dict(type='object', properties={}, additionalProperties=False)
        tool = dict(name='ss_sample_read', mode='query', label='Lectura', description='Read synthetic data.', parameters=args)
        (source/'stela-plugin.json').write_text(json.dumps(dict(api=1, id='sample', publisher='Fixture', version=version,
            command='ss-sample', entry='main.mjs', instructions='FIXTURE_PLUGIN_GUIDANCE', tools=[tool])))
        (source/'main.mjs').write_text("""import fs from 'node:fs';
const req=JSON.parse(fs.readFileSync(0,'utf8'));
fs.appendFileSync(req.projectDir+'/executed', '%s'+'\\n');
console.log(JSON.stringify({type:'result',text:'synthetic-ok'}));""" % version)
        path = root / (version + '.ssplugin')
        receipt = subprocess.check_output([node, '--experimental-strip-types', packer, source, path], cwd=root, env=env)
        releases.append((str(path), json.loads(receipt)['listing']))
    entry = dict(releases[1][1], channel='community', url='https://github.com/fixture/sample/releases/download/v1.2.0/sample.ssplugin')
    catalog.write_text(json.dumps(dict(catalog=1, entries=[entry])))
    registry = profile / 'ss-plugins' / 'registry.json'
    log = project / 'executed'
    args = pi_args(node, cli, 'Distribution') + ['-e', str(HERE/'plugins-provider.ts'), '--ss-sessions-disabled']
    args[args.index('--model')+1] = 'plugin-fixture/local'
    args[args.index('--no-approve')] = '--approve'
    t = Terminal(project, env, 'dist', 'Distribution', args)
    def wait(text):
        return t.wait(lambda lines, draft: has(lines, text), text)
    def submit(value, text):
        t.paste(value); t.key(b'\r'); return wait(text)
    def choose(n, text):
        t.key(b'\x1b[B' * n + b'\r'); return wait(text)
    def menu(count):
        submit('/ss-plugins', 'Instalados: '+str(count))
    def select_archive(index):
        menu(index); choose(index, 'Instalar o actualizar un plugin')
        return submit(releases[index][0], 'Revisar actualización' if index else 'Instalar sin activar')
    def close_list():
        wait('Instalados:'); t.key(b'\x1b')
        t.wait(lambda lines,_: not has(lines,'Instalados:') and has(lines,'Ctx '), 'editor')
    def close_sheet():
        t.key(b'\x1b'); wait('Intro: ver acciones'); close_list()
    try:
        wait('Ctx ')
        menu(0); choose(0, 'Instalar o actualizar un plugin'); submit(entry['url'], 'Sin conexión: usa un archivo local.')
        wait('Instalados: 0'); choose(2, 'canales sin autenticar'); screen = choose(0, 'Sin conexión: solo lectura.')
        assert has(screen, 'Tercero') and not has(screen, 'Descargar y revisar')
        choose(0, 'canales sin autenticar'); choose(1, 'Instalados: 0'); close_list()
        assert not registry.exists()
        screen = select_archive(0)
        for label in ('Autor declarado: Fixture', 'ss_sample_read (consulta)', 'Sin sandbox', 'Editor no autenticado', releases[0][1]['sha256']):
            assert has(screen, label), label
        choose(1, 'sample instalado e inactivo')
        assert not log.exists()
        wait('→ Activar…'); choose(0, 'Autorizar código externo'); choose(2, 'Activo en esta carpeta'); close_sheet()
        submit('Status one', 'Provider 1: true/true/false')
        before = registry.read_bytes()
        menu(1); choose(3, 'canales sin autenticar'); choose(0, 'Sin conexión: solo lectura.')
        choose(0, 'canales sin autenticar'); choose(1, 'Instalados: 1'); close_list()
        t.size(38)
        review = select_archive(1)
        assert has(review, 'Sin sandbox') and has(review, 'Se conserva la activación')
        assert has(review, 'Ver ficha completa') and has(review, '→ Cancelar')
        page = choose(2, 'Ficha · 1/')
        pages = []
        for n in range(2, 51):
            pages.extend(page)
            if has(page, 'Volver a la revisión'):
                break
            page = choose(0, f'Ficha · {n}/')
        for label in ('Autor declarado: Fixture', 'ss_sample_read', 'Versión nueva · 1.2.0'):
            assert label in ' '.join(' '.join(pages).split()), label
        choose(0, 'Revisar actualización'); choose(0, 'Instalados: 1'); close_list()
        t.size(146)
        assert before == registry.read_bytes()
        submit('Status two', 'Provider 2: true/true/false')
        select_archive(1); choose(1, 'sample 1.2.0 · Tercero'); wait('Activo en esta carpeta'); close_sheet()
        record = json.loads(registry.read_text())['items'][0]
        assert record['version'] == '1.2.0' and record['preferences'] == json.loads(before)['items'][0]['preferences'] and record['preferences'][0]['remember']
        assert record['instance'] != json.loads(before)['items'][0]['instance']
        submit('Status three', 'Provider 3: true/true/false')
        menu(1); choose(0, 'Activo en esta carpeta'); choose(3, 'retirar el permiso'); choose(1, '→ Activar…'); close_sheet()
        submit('/ss-sample', 'Plugin inactivo. Usa /ss-plugins.')
        assert not log.exists()
        menu(1); choose(0, '→ Activar…'); choose(0, 'Autorizar código externo'); choose(1, 'Activo en este chat'); close_sheet()
        submit('Run example', 'Provider 5: true/true/true')
        assert log.read_text() == '1.2.0\n'
    finally:
        t.close()

    # Keep Pi offline; replace Sessions with a test transport and a fresh registry.
    remote = root / 'mock-profile'; remote.mkdir(mode=0o700)
    mock_args = args.copy(); mock_args.remove('--ss-sessions-disabled')
    mock_args[mock_args.index(str(HERE/'../../index.ts'))] = str(HERE/'plugin-releases.ts')
    t = Terminal(project, dict(env, PI_CODING_AGENT_DIR=str(remote)), 'release', 'Distribution', mock_args)
    transfers = project / 'transfers'
    def review_release():
        menu(0); choose(2, 'Consultar catálogo público'); choose(1, 'example 1.2.0')
        t.key(b'\r')
        view = t.wait(lambda lines, _: has(lines, 'Descargar y revisar') or has(lines, 'Siguiente página'), 'catalog review')
        if has(view, 'Siguiente página'):
            assert not has(view, 'Descargar y revisar') and has(view, '→ Cancelar')
            choose(1, 'Descargar y revisar')
    try:
        wait('[Extensions]')
        assert not transfers.exists()
        review_release(); choose(1, 'Cancelar descarga')
        t.key(b'\x1b')
        t.wait(lambda lines, _: not has(lines, 'Cancelar descarga') and transfers.read_text().endswith('cancelled\n'), 'cancelled')
        assert not (remote/'ss-plugins').exists()
        wait('Instalados: 0'); t.key(b'\x1b')
        t.wait(lambda lines,_: not has(lines, 'Instalados: 0'), 'return to chat')
        t.size(38)
        review_release(); first = choose(1, 'Instalar sin activar')
        assert has(first, 'Página 1 de 2') and has(first, '→ Cancelar') and has(first, 'Siguiente página'), '\n'.join(first)
        assert not has(first, 'Instalar como tercero') and not has(first, 'Cancelar descarga')
        screen = choose(1, 'Instalar como tercero')
        assert has(screen, '→ Cancelar') and has(screen, 'Ver ficha completa') and has(screen, 'Página anterior'), '\n'.join(screen)
        assert has(first, 'ss_example_action_8') and has(screen, 'SHA-256 archivo:')
        choose(3, 'Página 1 de 2'); choose(1, 'Instalar como tercero')
        page = choose(2, 'Ficha · 1/')
        pages = []
        for n in range(2, 51):
            pages.extend(page)
            if has(page, 'Volver a la revisión'):
                break
            page = choose(0, f'Ficha · {n}/')
        for label in ('Autor declarado: Fixture Lab', 'ss_example_action_8', 'Sin sandbox', 'SHA-256 archivo:', 'Synthetic operation 8.'):
            assert label in ' '.join(' '.join(pages).split()), label
        choose(0, 'Página 1 de 2'); choose(1, 'Instalar como tercero'); t.key(b'\r')
        t.wait(lambda lines, _: not has(lines, 'Instalar como tercero'), 'cancelled final review')
        assert transfers.read_text().splitlines() == ['catalog', 'package', 'cancelled', 'catalog', 'package']
        assert not (remote/'ss-plugins').exists()
    finally:
        t.close()
