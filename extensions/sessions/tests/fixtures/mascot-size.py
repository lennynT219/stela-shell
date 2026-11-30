"""Read actual Kitty rectangles in both Pi renderers; never invoke a provider or an image converter."""
import os
import sys
from activity_fixture import pi_args, workspace
from draft_rows import draft_row_start
from kitty_portrait import PLACEMENT, without_images
from terminal_fixture import Terminal

FOOTER = 'Ctx 0% · US$0.00 · deterministic'
WIDTH = 54


def check(mode):
    with workspace() as (root, profile):
        (profile/'settings.json').write_text('{"editorPaddingX":0}')
        env = {'PATH': os.environ['PATH'], 'HOME': str(root), 'TMPDIR': str(root), 'TERM': 'xterm-256color',
               'PI_OFFLINE': '1', 'PI_CODING_AGENT_DIR': str(profile), 'PI_IMAGE_PROTOCOL': 'kitty'}
        args = pi_args(*sys.argv[1:3], 'Stela'); args[args.index('fullscreen')] = mode
        t = Terminal(root, env, 'size', 'Stela', args)
        try:
            t.size(WIDTH)
            t.wait(lambda ls, d: any(PLACEMENT.search(s) and len(without_images(s)) == WIDTH for s in ls), 'initial size')
            draft, visual = '', []
            # 54 columns less 8 for Stela, 1 right inset and 1 cursor cell = 44 text cells.
            for logical, rows in [('First.', ['First.']), ('Second.', ['Second.']), ('X' * 51, ['X' * 44, 'X' * 7]),
                                  ('After dense.', ['After dense.']), ('Free again.', ['Free again.'])]:
                addition = ('\n' if draft else '') + logical
                t.paste(addition); draft += addition; visual.extend(rows)
                lines = t.wait(lambda ls, d: d == draft and draft_row_start(ls, visual) is not None,
                               mode + ': ' + repr(logical))
                text = [without_images(s).rstrip() for s in lines]
                foot, = [i for i, s in enumerate(text) if s == FOOTER]
                start = draft_row_start(lines, visual); last = start + len(visual) - 1
                assert foot == last + 2, (foot, last)  # One shaded row, then the exposed part at the footer.
                x = WIDTH - 1 - 8
                assert all(len(s) <= x for s in text[start:last + 1]), 'draft overlaps the portrait lane'
                places = [(m.start(), y, int(m[1]), int(m[2])) for y, s in enumerate(lines) if (m := PLACEMENT.search(s))]
                expected = ([(x, y, 8, 1) for y in range(foot - 3, foot + 1)] if mode == 'regular'
                            else [(x, foot - 3, 8, 4)])
                assert places == expected, (places, expected)
        finally:
            t.close()


check('fullscreen'); check('regular'); print('Both layouts verified')
