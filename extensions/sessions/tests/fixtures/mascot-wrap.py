"""Long draft text wraps in Pi, not in the input buffer, alongside the full-size portrait."""
import json
import os
from pathlib import Path
import sys
import unicodedata

from activity_fixture import pi_args, workspace
from kitty_portrait import PACKET, tiles, without_images
from terminal_fixture import Terminal

WIDTH = 54
# 54 columns - 8 portrait cells - 1 right inset - 1 native cursor cell (paddingX=0).
EDGE = WIDTH - 8 - 1 - 1


def check(mode):
    with workspace() as (root, profile):
        (profile / 'settings.json').write_text(json.dumps({'editorPaddingX': 0}))
        env = {'PATH': os.environ['PATH'], 'HOME': str(root), 'TMPDIR': str(root), 'TERM': 'xterm-256color',
               'PI_OFFLINE': '1', 'PI_CODING_AGENT_DIR': str(profile), 'PI_IMAGE_PROTOCOL': 'kitty'}
        args = pi_args(*sys.argv[1:3], 'Stela'); args[args.index('fullscreen')] = mode
        session = root / 'wrap.jsonl'
        i = args.index('--no-session'); args[i:i+1] = ['--session', str(session)]
        args[args.index('ss-fixture/deterministic')] = 'ss-work-fixture/text'
        args.extend(['--extension', str(Path(__file__).with_name('mascot-work-stream.ts').resolve())])
        t = Terminal(root, env, 'wrap', 'Stela', args)
        try:
            t.size(WIDTH)

            def see(draft, width, expected):
                def ready(lines, stored):
                    text = [without_images(s).rstrip() for s in lines]
                    if stored != draft or not tiles(lines):
                        return False
                    return all(row in text for row in expected) and any(s.startswith('Ctx ') for s in text)
                screen = t.wait(ready, f'{mode} {width} columns / {expected!r}')
                text = [without_images(s).rstrip() for s in screen]
                at = text.index(expected[0]); assert text[at:at+len(expected)] == expected, text
                stamps = tiles(screen)
                assert [(s.cols, s.rows) for s in stamps] == ([(8, 1)] * 4 if mode == 'regular' else [(8, 4)])
                for s in stamps:
                    prefix = screen[s.y][:PACKET.search(screen[s.y]).start()]
                    # This fixture uses ASCII, CJK and combining accents; count their *cells*, not code points.
                    start = sum(0 if unicodedata.combining(c) else 2 if unicodedata.east_asian_width(c) in ('W', 'F') else 1 for c in prefix)
                    assert start == width - 9, (start, prefix)
                bottom = stamps[-1].y + stamps[-1].rows - 1
                # One shaded row below the last visual text row; the exposed image shares the footer.
                assert bottom == at + len(expected) + 1 and text[bottom].startswith('Ctx ')
                assert sum(s.startswith('Ctx ') for s in text) == 1
                return at, bottom

            first = 'a' * EDGE
            t.paste(first); see(first, WIDTH, [first]); t.key(b'Z'); dense = first + 'Z'
            see(dense, WIDTH, [first, 'Z'])
            # Up keeps visual column 1, even though logically we're editing one line.
            t.key(b'\x1b[A'); t.key(b'!'); dense = 'a!' + 'a' * (EDGE - 1) + 'Z'
            row, bottom = see(dense, WIDTH, [dense[:EDGE], dense[EDGE:]])
            if mode == 'fullscreen':
                # Stela's exposed part is still a button when her two text neighbours have wrapped.
                for end in ('M', 'm'):
                    t.key(f'\x1b[<0;{WIDTH-4};{bottom+1}{end}'.encode())
                t.wait(lambda ls, d: d == dense and any('Panel · [Cerrar]' in s for s in ls), 'panel from wrapped draft')
                t.key(b'\x1b'); row, _ = see(dense, WIDTH, [dense[:EDGE], dense[EDGE:]])
                # Click the second visual row at column 0, not the next logical line.
                for end in ('M', 'm'):
                    t.key(f'\x1b[<0;1;{row + 2}{end}'.encode())
                t.key(b'?'); dense = dense[:EDGE] + '?' + dense[EDGE:]
                see(dense, WIDTH, [dense[:EDGE], dense[EDGE:]])
            t.size(86); see(dense, 86, [dense]); t.size(WIDTH); see(dense, WIDTH, [dense[:EDGE], dense[EDGE:]])
            t.key(b'\x05')  # logical line end
            # Move an entire word to the next row. Real newlines and grapheme clusters survive resize/wrap.
            lead = 'b' * (EDGE - 2) + ' '; word = '界e\u0301fin'
            t.paste('\n' + lead + word)
            draft = dense + '\n' + lead + word
            see(draft, WIDTH, [dense[:EDGE], dense[EDGE:], lead.rstrip(), word])
            # Changing the visual layout never submits a turn. Only Enter sends the original text.
            def sent():
                entries = [json.loads(line) for line in session.read_text().splitlines()] if session.exists() else []
                return [m['content'] for e in entries if e.get('type') == 'message' and (m := e['message']).get('role') == 'user']
            assert sent() == []
            t.key(b'\r'); t.wait(lambda ls, d: not d and any('TEXTO_EN_CURSO' in s for s in ls), 'submitted offline')
            t.key(b'\x1bOR')  # F3: finish the synthetic answer so Pi flushes the session
            t.wait(lambda ls, d: bool(sent()), 'recorded input')
            content, = sent()
            assert (content if isinstance(content, str) else ''.join(b['text'] for b in content if b['type'] == 'text')) == draft
        finally:
            t.close()


check('fullscreen'); check('regular'); print('Verified soft wrap and fixed portrait in both layouts')
