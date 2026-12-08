"""Real Pi in a private Linux PTY. Check semantic rows, ANSI family colors, image delivery and replay."""
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import select
import signal
import struct
import subprocess
import sys
import termios
import time
from activity_fixture import HERE, workspace
from kitty_portrait import PACKET, without_images

ANSI = re.compile(r'\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)')
SGR = re.compile(r'(\x1b\[[0-9;]*m)')
STAMP = re.compile(r'\x1b\[(\d+)G\x1b_G[^;\x1b]*,c=2,r=1,')
BATCH = '</> Codemode · 6 acciones'
TEST_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+xde0AAAAASUVORK5CYII='


def plain(line):
    return ANSI.sub('', without_images(line))


def words(line):
    return plain(line).rstrip().removesuffix('▸').removesuffix('▾').strip()


def batch_at_width(lines, width):
    # The painted margin of this known card spans the viewport; do not accept a pre-resize snapshot.
    return any(i > 0 and words(row).startswith(BATCH) and plain(lines[i-1]) == ' ' * width
               for i, row in enumerate(lines))


class Term:
    def __init__(self, root, profile, name='', truecolor=True):
        self.frame = root/('frame'+name+'.json'); self.log = b''
        self.fd, slave = pty.openpty()
        self.resize(116)
        env = {'HOME': str(root), 'PATH': os.environ['PATH'], 'TMPDIR': str(root), 'TERM': 'xterm-256color',
               'PI_OFFLINE': '1', 'PI_CODING_AGENT_DIR': str(profile), 'PI_TRUE_COLOR': '1' if truecolor else '0', 'PI_IMAGE_PROTOCOL': 'kitty',
               'SS_BLOCK_FRAME': str(self.frame), 'SS_BLOCK_NAME': name, 'NO_UPDATE_NOTIFIER': '1'}
        self.p = subprocess.Popen([*sys.argv[1:3], '--offline', '--session', str(root/('trial'+name+'.jsonl')), *(['--name', name] if name else []), '--tui-mode', 'fullscreen',
            '--no-approve', '--no-mcp', '--no-extensions', '--no-context-files', '--no-skills', '--no-prompt-templates',
            '-e', 'builtin:codemode', '-e', str(HERE/'../../index.ts'), '-e', str(HERE/'blocks.ts'),
            '--tools', '+codemode,+ss_knowledge_update', '--model', 'ss-blocks/test'], cwd=root, env=env,
            stdin=slave, stdout=slave, stderr=slave, start_new_session=True)
        os.close(slave)

    def resize(self, width, height=120):
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack('HHHH', height, width, 0, 0))
        if hasattr(self, 'p'): self.p.send_signal(signal.SIGWINCH)

    def send(self, key): os.write(self.fd, key)

    def click_row(self, raw, prefix, offset=0):
        y=next(i+1 for i,s in enumerate(raw.splitlines()) if words(s).startswith(prefix))+offset
        for suffix in ('M','m'): self.send(f'\x1b[<0;4;{y}{suffix}'.encode())

    def drain(self, timeout=.025):
        if select.select([self.fd], [], [], timeout)[0]: self.log = (self.log + os.read(self.fd, 120000))[-2000000:]

    def output(self, word):
        end = time.monotonic()+10
        while time.monotonic()<end and self.p.poll() is None:
            self.drain()
            if word in plain(self.log.decode(errors='replace')): return
        raise AssertionError('missing output: '+word+'\n'+plain(self.log.decode(errors='replace'))[-5000:])

    def snapshot(self, predicate, what, width=None):
        end = time.monotonic()+9; clean=''
        while time.monotonic()<end and self.p.poll() is None:
            self.send(b'\x1b[19~'); sent=time.monotonic()
            while time.monotonic()-sent < .14:
                self.drain(.012)
                if self.frame.exists():
                    data=json.loads(self.frame.read_text()); self.frame.unlink()
                    rows = data['lines']
                    clean = '\n'.join(filter(None, map(words, rows)))
                    if (width is None or batch_at_width(rows, width)) and predicate(clean):
                        self.native = data['native']
                        return '\n'.join(rows),clean,data['draft']
                    break
        raise AssertionError(what+'\n'+clean[-8000:])

    def close(self):
        if self.p.poll() is None: os.killpg(self.p.pid, signal.SIGTERM)
        try: self.p.wait(3)
        except subprocess.TimeoutExpired: os.killpg(self.p.pid, signal.SIGKILL); self.p.wait()
        os.close(self.fd)


def xterm(n):
    assert 16 <= n <= 255, n
    cube = [0,95,135,175,215,255]; i = n-16
    return (8+10*(n-232),)*3 if n >= 232 else (cube[i//36],cube[i//6%6],cube[i%6])


def colors(ansi, layer):
    """Decode the colors Pi actually painted, independently of the extension's palette."""
    result = []
    for spec in re.findall(r'\x1b\['+str(layer)+r';(2;\d+;\d+;\d+|5;\d+)m', ansi):
        mode,*v = map(int,spec.split(';'))
        result.append(tuple(v) if mode == 2 else xterm(v[0]))
    return result


# Approved solid fills in this transcript, not the one-cell gradient at the left.
SWATCHES = {
    'code': ('192c4d', 'b6c8e7', 18, 110),
    'group': ('174a59', 'd1f0fb', 23, 159),
    'knowledge': ('3a3e61', 'cbd1fb', 55, 147),
    'memory': ('36274d', 'cec2e7', 54, 183),
    'images': ('5e3c5e', 'e8bde5', 96, 182),
}


def swatch(native, family):
    light = native['appearance'] == 'light'
    choices = SWATCHES[family]
    return xterm(choices[2+light]) if native['mode'] == '256color' else tuple(bytes.fromhex(choices[light]))


def base_fill(line):
    samples = colors(line,48)
    assert samples, ('missing fill', words(line))
    return samples[-1]


def verify_stamp(line, margin):
    match = STAMP.search(line)
    assert match and int(match[1]) == margin+1, ('missing two-cell Kitty title at margin', margin, words(line))
    row = plain(line)
    assert len(row) - len(row.lstrip()) == margin+3, ('title gap', words(line))


def set_theme(profile, name):
    settings = profile/'settings.json'
    values = json.loads(settings.read_text()) if settings.exists() else {}
    settings.write_text(json.dumps({**values, 'theme':name}))


def verify_frame(ansi, first, last, fill):
    assert 1 <= first <= last < len(ansi)-1
    assert not words(ansi[first-1]) and not words(ansi[last+1]), ('card margins', first, last)
    for i in range(first-1,last+2):
        line = without_images(ansi[i])
        assert base_fill(line) == fill, (i, words(line), base_fill(line), fill)
        active, first_cell = None, True
        for frag in SGR.split(line):
            if SGR.fullmatch(frag):
                bg = colors(frag,48)
                if bg: active = bg[-1]
                elif frag in ('\x1b[0m','\x1b[m','\x1b[49m'): active = None
            elif (cells := plain(frag)):
                # Only the first existing padding cell may differ; no reset may uncover any other cell.
                assert active == fill or (first_cell and cells == ' ' and active is not None), (i, words(line), active, fill)
                first_cell = False
    assert colors(ansi[last+1],48) == [fill], ('edge must end at the exact fill', last)
    for i in (first-2, last+2):
        if 0 <= i < len(ansi) and not words(ansi[i]):
            assert fill not in colors(ansi[i],48), ('unexpected extra padding', i, fill)


def verify_fold(raw, native, width=116):
    ansi = raw.splitlines()
    lines = list(map(words, ansi))
    text = '\n'.join(lines)
    groups = [i for i,s in enumerate(lines) if s == 'Leer ×2']
    assert len(groups) == 2, text  # One direct group plus one inside an actual script.
    direct, first_child = groups
    for s in ['ausente.txt','Archivo editado','cambio.txt','Archivo escrito · anterior.txt','</> Codemode · 1 acción',
              'Falló la ejecución','</> Codemode · Script completado','</> Codemode · ✗ El script falló','</> Codemode · ✗ Tiempo agotado']:
        assert s in text, (s,text)
    assert 'CONTENIDO_NOTA_INTERNO' not in text and 'SALIDA_FILTRADA' not in text and 'await tools.' not in text
    assert '{} Lote' not in text and 'Falló el lote' not in text and '0 acciones' not in text
    tag = next(i for i,s in enumerate(lines) if s.startswith(BATCH))
    assert direct < tag
    if 'Revisar resultados' in lines[tag]: assert first_child == tag+1
    else: assert first_child == tag+2 and lines[tag+1] == '! Revisar resultados'
    end = lines.index('', first_child)
    children = lines[first_child:end]
    assert children[:4] == ['Leer ×2','Archivo escrito · lote.txt','Leer · Árbol de diseño','Leer  ! Parcial'], children
    assert ' '.join(' '.join(children[4:]).split()) == 'Leer ✗ Permiso denegado en la prueba no.txt', children
    verify_frame(ansi,tag,end-1,swatch(native,'code'))
    verify_frame(ansi,direct,direct,swatch(native,'group'))

    margin = 2 if width == 38 else 3
    assert plain(ansi[tag]).index('</>') == margin
    verify_stamp(ansi[direct],margin)
    families = ['code','files','files','knowledge','web','files']; inks = {}
    for i,family in zip([tag,*range(first_child,first_child+5)],families):
        if i != tag: verify_stamp(ansi[i],margin)
        ink = colors(ansi[i],38)[0]
        assert inks.setdefault(family,ink) == ink, (family, lines[i])
    assert colors(ansi[direct],38)[0] == inks['files']
    if native['mode'] == 'truecolor': assert len(set(inks.values())) == len(inks)
    standalone_inks = {}
    for title,detail,family in [('Listar','1 nota','knowledge'),('Actualizar','Árbol de diseño · Actualizada','knowledge'),
                                ('Generar','vista 1 · Sin guardar','images'),('Guardar memoria','! Guardado sin confirmar','memory')]:
        i = lines.index(title)
        assert lines[i+1] == detail, (title, lines[i:i+3])
        verify_stamp(ansi[i],margin)
        verify_frame(ansi,i,i+1,swatch(native,family))
        ink = colors(ansi[i],38)[0]
        assert standalone_inks.setdefault(family,ink) == ink, (family, lines[i])
    # Pi's light indexed palette has a different Knowledge ink inside the darker Codemode batch.
    if native['mode'] == 'truecolor' or native['appearance'] != 'light':
        assert standalone_inks['knowledge'] == inks['knowledge']


def verify_expanded(raw, folded, width=116):
    lines=raw.splitlines(); old=folded.splitlines()
    def surface(name):
        return base_fill(next(line for line in old if words(line).startswith(name)))
    def block(header,old_title,contains=None):
        for i,line in enumerate(lines):
            if not words(line).startswith(header): continue
            j=i+1
            # A blank unpainted line separates Pi tool components. Blank content lines inside the card keep its fill.
            while j<len(lines) and (words(lines[j]) or colors(lines[j],48)): j+=1
            text='\n'.join(map(words, lines[i:j])).rstrip()
            if contains and contains not in text: continue
            verify_frame(lines,i,j-2,surface(old_title))
            if not header.startswith(('</>', '>_')): verify_stamp(line,2 if width == 38 else 3)
            return text
        raise AssertionError('missing expanded '+header+'\n'+'\n'.join(map(words, lines))[-8500:])
    read=block('Leer · read','Leer ×2','TEXTO_ALFA'); assert 'Entrada' in read and 'Resultado' in read
    assert 'TEXTO_BETA' in block('Leer · read','Leer ×2','TEXTO_BETA')
    batch=block(BATCH,BATCH); assert batch.count('</> Codemode')==batch.count('6 acciones')==1
    script=block('</> Codemode · Script completado','</> Codemode · Script completado'); assert '\nSalida\nSCRIPT_SIN_HERRAMIENTAS' in script
    assert '0 acciones' not in '\n'.join(map(words,lines))
    assert batch.count('Leer · read')==3 and batch.count('Archivo escrito · write')==1,batch
    assert '✓ read {' not in batch and '\ncodemode\n' not in batch and all(s in batch for s in ['Permiso denegado','Código','Salida','SALIDA_FILTRADA']),batch
    assert batch.index('Leer · read') < batch.index('\nCódigo\n') < batch.index('\nSalida\n')
    output = batch.split('\nSalida\n',1)[1]; assert 'Primera línea\nSegunda línea' in output,output
    mem=block('Guardar memoria','Guardar memoria'); assert 'ss_memory_save' in mem and mem.count('Guardar memoria')==1
    assert all(s in mem for s in ['Motivo del ensayo','Entrada','Resultado','save_unconfirmed']),mem
    cmd=block('>_ Ejecutar · bash','>_ Ejecutar'); assert cmd.count('>_ Ejecutar')==1 and 'Comando' in cmd and 'Salida' in cmd
    assert cmd.count("printf 'RESULTADO_")==1 and 'RESULTADO_TERMINAL' in cmd,cmd
    diff=block('Archivo editado','Archivo editado')
    applied, _ = diff.split('Cambios aplicados\n',1)[1].split('\nEntrada · edit',1)
    assert re.search(r'-\s*1 texto antiguo',applied) and re.search(r'\+\s*1 texto nuevo',applied),applied


with workspace() as (root, profile):
    (root/'a.txt').write_text('TEXTO_ALFA'); (root/'b.txt').write_text('TEXTO_BETA'); (root/'cambio.txt').write_text('texto antiguo\n')
    set_theme(profile,'dark'); t=Term(root,profile)
    try:
        t.output('[Extensions]'); t.send(b'\x1b[200~probar\x1b[201~\r')
        t.output('¿Autorizar lectura en la prueba?'); t.send(b'\x1b'); t.output('FIN_DE_BLOQUES')
        raw,_,_=t.snapshot(lambda s:'FIN_DE_BLOQUES' in s,'final folded frame'); assert t.native['name']=='dark'; verify_fold(raw,t.native)
        ansi = raw.splitlines()
        sent = next(i for i,s in enumerate(ansi) if words(s)=='probar')
        sent_fill = base_fill(ansi[sent])
        assert sent_fill not in (swatch(t.native,'code'),swatch(t.native,'group'))
        verify_frame(ansi,sent,sent,sent_fill)
        assert any(h.startswith('a=T,f=100,') and data == TEST_PNG for h,data in PACKET.findall(t.log.decode(errors='replace'))), 'missing native Kitty transmission of the fixture PNG'
        assert (root/'lote.txt').read_text()=='OK' and (root/'anterior.txt').read_text()=='SE CONSERVA' and not (root/'no.txt').exists()
        calls_path=Path(str(t.frame)+'.calls'); calls=calls_path.read_bytes(); assert calls.splitlines().count(b'write')==2
        # Click only the direct group's leader: its still-folded sibling becomes visible but neither changes color.
        glacier = swatch(t.native,'group')
        t.click_row(raw,'Leer ×2',offset=-1); clicked,_,_=t.snapshot(lambda s:'TEXTO_ALFA' in s and 'b.txt' in s and 'TEXTO_BETA' not in s,'open one direct read by mouse')
        rows = clicked.splitlines(); labels = list(map(words, rows))
        sibling = labels.index('b.txt')
        assert labels[sibling-1] == 'Leer' and all(base_fill(rows[i]) == glacier for i in [labels.index('TEXTO_ALFA'),sibling-1,sibling])
        t.click_row(clicked,'Leer · read'); t.snapshot(lambda s:'TEXTO_ALFA' not in s and s.count('Leer ×2')==2,'collapse direct read by mouse')
        t.send(b'\x1b[200~borrador\x1b[201~'); t.resize(38)
        raw,_,d=t.snapshot(lambda s:'Parcial' in s and 'Falló la ejecución' in s and 'borrador' in s,'narrow terminal',width=38)
        assert d=='borrador'; verify_fold(raw,t.native,38)
        folded=raw; t.resize(116,270); t.send(b'\x0f')
        raw,_,d=t.snapshot(lambda s:all(k in s for k in ('Cambios aplicados','SALIDA_FILTRADA','TEXTO_BETA','borrador')),'expanded details',width=116)
        verify_expanded(raw,folded); assert d=='borrador'
        t.resize(38,330)
        raw,_,d=t.snapshot(lambda s:all(k in s for k in ('TEXTO_BETA','RESULTADO_TERMINAL','Cambios aplicados','borrador')),'expanded narrow',width=38)
        verify_expanded(raw,folded,38); assert d=='borrador'
        t.send(b'\x0f'); t.resize(116)
        raw,_,d=t.snapshot(lambda s:'SALIDA_FILTRADA' not in s and 'FIN_DE_BLOQUES' in s and 'borrador' in s,'folded again',width=116)
        verify_fold(raw,t.native); assert d=='borrador'
    finally: t.close()
    # Open the same fixture branch in another process; titles and partials may not be reconstructed from script text.
    for name,truecolor in [('light',True),('light',False),('dark',False),('system',True)]:
        set_theme(profile,name); t=Term(root,profile,truecolor=truecolor)
        try:
            t.output('FIN_DE_BLOQUES'); raw,_,_=t.snapshot(lambda s:'FIN_DE_BLOQUES' in s,'reopened with '+name)
            assert t.native['name']==name and (t.native['mode']=='truecolor')==truecolor,t.native
            verify_fold(raw,t.native)
            if name=='light' and not truecolor:
                folded=raw; t.resize(116,270); t.send(b'\x0f')
                raw,_,_=t.snapshot(lambda s:'Cambios aplicados' in s and 'TEXTO_ALFA' in s,'expanded after reopen with indexed colors'); verify_expanded(raw,folded)
        finally: t.close()
    assert calls_path.read_bytes()==calls, 'expanding or reopening must not execute any calls'
    print('Terminal colors, native permission and image, folded/expanded rows and session replay verified.')

with workspace() as (root, profile):
    a=Term(root,profile,'Desarrollo')
    try:
        b=Term(root,profile,'Diseño')
        try:
            # Drain both startup frames before discovery; the extension list precedes the live editor.
            for t in (a,b): t.snapshot(lambda s:'Escribe un mensaje…' in s and 'Ctx' in s,'peer editor is ready')
            a.send(b'\x1b[200~Lista las sesiones\x1b[201~\r')
            a.output('Sesiones disponibles: Diseño')
            a.send('\x1b[200~Envía saludo\x1b[201~\r'.encode())
            a.output('FIN_DEL_ENVÍO'); b.output('LLEGÓ_EL_MENSAJE')
            sent,sender,_=a.snapshot(lambda s:'Aceptado para entrega' in s,'sender display name')
            closed,receiver,_=b.snapshot(lambda s:'💬 Recibido de\nDesarrollo' in s,'receiver display name')
            assert 'Enviar\n→ Diseño · Aceptado para entrega' in sender and 'Sesiones disponibles: Diseño' in sender
            verify_stamp(next(l for l in sent.splitlines() if words(l)=='Enviar'),3)
            assert 'Saludos desde la prueba' not in receiver
            for s in (sender,receiver): assert not re.search(r'\b[a-f0-9]{32}\b', s), s
            b.send(b'\x0f'); opened,_,_=b.snapshot(lambda s:'Saludos desde la prueba' in s and 'From activation:' in s,'expanded peer protocol')
            tint=next(base_fill(l) for l in closed.splitlines() if '💬 Recibido de' in words(l))
            for marker in ['💬 Recibido de','From activation:','Saludos desde la prueba']:
                assert any(marker in words(l) and base_fill(l)==tint for l in opened.splitlines()),marker
        finally: b.close()
    finally: a.close()
    print('Named sender and receiver, requested list and expanded peer message verified.')
