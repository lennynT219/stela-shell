"""Locate expected visual rows in a Pi frame without deriving them from the product's layout."""
from kitty_portrait import without_images
from terminal_fixture import ANSI


def draft_row_start(lines, expected):
    """Match consecutive complete rows, not a substring of an unwrapped line."""
    assert expected
    # The text button is at the right edge and is not part of these fixture drafts.
    text = [ANSI.sub('', without_images(s)).removesuffix(' [Panel] ').removeprefix('  ').rstrip() for s in lines]
    return next((i for i in range(len(text) - len(expected) + 1) if text[i:i + len(expected)] == expected), None)
