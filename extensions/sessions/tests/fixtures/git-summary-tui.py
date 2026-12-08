"""Check live Git refresh in Pi's 38-cell Panel and narrow view, without contacting a server."""
import json
import os
import re
import subprocess
import time
from activity_fixture import workspace
from terminal_fixture import Terminal, has, ANSI

WIDE, RAIL = 146, 38
FIELDS = ('↑1', '↓0', '1 💾︎', '1 📄︎⁺')
COUNTERS = ' '.join(FIELDS)

with workspace() as (root,profile):
    env={'HOME':str(root),'PATH':os.environ['PATH'],'TMPDIR':str(root),'TERM':'xterm-256color','PI_CODING_AGENT_DIR':str(profile),'PI_OFFLINE':'1','PI_TRUE_COLOR':'1'}
    t=Terminal(root,env,'git-rail','Actividad')
    def git(*args): subprocess.run(['git','-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgSign=false',*args],cwd=root,env=env,check=True,stdout=subprocess.DEVNULL)
    def has_row(lines): return any('↑' in s and '↓' in s and 'feature/' in s for s in lines)
    branch='feature/actividad-con-un-nombre-muy-largo'
    try:
        t.size(WIDE)
        t.wait(lambda l,d:bool(l),'started'); t.key(b'\x1ba'); t.wait(lambda l,d:has(l,'Brain ✦') and not has_row(l),'open panel without repo')
        assert not (root/'.git').exists()
        git('init','-qb',branch)
        # Exclude only the private PTY fixtures, so the two file counts describe this sample.
        (root/'.git/info/exclude').write_text('/profile/\n/sample.txt\n/git-rail.json\n/git-rail.json.tmp\n')
        f=root/'data'; f.write_text('keep\nremove\n'); git('add','data'); git('commit','-qm','base')
        git('branch','local-base'); git('branch','--set-upstream-to=local-base'); git('commit','--allow-empty','-qm','ahead')
        f.write_text('keep\nfirst\nsecond\n'); (root/'new file').write_text('not staged\n'); t.paste('borrador')
        def row(lines): return sum(s.find('feature/') >= WIDE-RAIL and COUNTERS in s for s in lines)==1
        t.wait(lambda l,d:d=='borrador' and row(l),'colored file counts in the rail after live refresh')
        # Read the actual colored frame, not the presentation model. ANSI removed only for locating the row.
        t.key(b'\x1b[19~'); end=time.monotonic()+2
        while not t.frame.exists() and time.monotonic()<end: t.drain(.02)
        data=json.loads(t.frame.read_text()); t.frame.unlink()
        matching=[s for s in data['lines'] if COUNTERS in ANSI.sub('',s)]
        raw, = matching
        inks=[re.search(r'\x1b\[(38;(?:2;\d+;\d+;\d+|5;\d+))m'+re.escape(word),raw) for word in FIELDS]
        assert all(inks) and len({m[1] for m in inks})==4, repr(raw)
        t.size(38); t.wait(lambda l,d:has(l,COUNTERS) and d=='borrador','narrow fallback')
        t.key(b'\x1ba'); t.wait(lambda l,d:d=='borrador' and not has_row(l),'closed and draft retained')
    finally: t.close()
    print('Git rail verified')
