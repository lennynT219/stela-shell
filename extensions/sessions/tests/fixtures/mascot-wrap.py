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
PORTRAIT, RIGHT, PADDING = 8, 1, 2
# The editor keeps at least two native cells on each side, even with editorPaddingX=0.
EDGE = WIDTH - PORTRAIT - RIGHT - 2 * PADDING
FOOTER = 'Ctx ──────── 0% · US$0.00  │  text'


def cells(text):
    # The fixture uses ASCII, CJK and combining accents.
    return sum(0 if unicodedata.combining(c) else 2 if unicodedata.east_asian_width(c) in ('W', 'F') else 1 for c in text)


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

            def see(draft, width, expected=None):
                # The empty hint follows the cursor, while actual text starts at the native left inset.
                visual = ['   Escribe un mensaje…'] if expected is None else [(' ' * PADDING + row).rstrip() for row in expected]
                x = width - PORTRAIT - RIGHT
                def column(lines, stamp):
                    line = lines[stamp.y]
                    return cells(line[:PACKET.search(line).start()])

                def ready(lines, stored):
                    if stored != draft:
                        return False
                    text = [without_images(s).rstrip() for s in lines]
                    stamps = tiles(lines)
                    return (stamps and column(lines, stamps[0]) == x and FOOTER in text and
                            any(text[i:i+len(visual)] == visual for i in range(len(text))))

                screen = t.wait(ready, f'{mode} {width} columns / {visual!r}')
                text = [without_images(s).rstrip() for s in screen]
                at = next(i for i in range(len(text)) if text[i:i+len(visual)] == visual)
                foot, = [i for i,s in enumerate(text) if s.startswith('Ctx ')]
                stamps = tiles(screen)
                # Whole portrait in fullscreen; exactly four consecutive bands in regular mode.
                placement = [(x, foot-3, PORTRAIT, 4)] if mode == 'fullscreen' else [(x,y,PORTRAIT,1) for y in range(foot-3,foot+1)]
                assert [(column(screen,s),s.y,s.cols,s.rows) for s in stamps] == placement
                assert all(cells(row) <= x for row in text[at:at+len(visual)])
                assert foot == at + len(visual) + 1 and not text[foot-1].strip(), (foot,at,visual)
                return at, foot

            see('', WIDTH)
            draft, visual = '', []
            for logical, rows in [('First.', ['First.']), ('Second.', ['Second.']),
                                  ('X' * (EDGE+7), ['X' * EDGE, 'X' * 7]),
                                  ('After dense.', ['After dense.']), ('Free again.', ['Free again.'])]:
                addition = ('\n' if draft else '') + logical
                t.paste(addition); draft += addition; visual.extend(rows)
                see(draft, WIDTH, visual)
            t.key(b'\x03'); see('', WIDTH)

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
                t.wait(lambda ls, d: d == dense and any('Stela' in s and '×' in s for s in ls) and
                       any('Brain ✦' in s for s in ls), 'panel from wrapped draft')
                t.key(b'\x1b'); row, _ = see(dense, WIDTH, [dense[:EDGE], dense[EDGE:]])
                # Click the second visual row at column 0, not the next logical line.
                for end in ('M', 'm'):
                    t.key(f'\x1b[<0;{PADDING + 1};{row + 2}{end}'.encode())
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
