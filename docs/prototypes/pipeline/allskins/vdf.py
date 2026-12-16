"""Tolerant Valve KeyValues reader for items_game.txt.

items_game repeats top-level section names (there are eight separate "items" blocks and
more than twenty "paint_kits" blocks - the DLC appends rather than merges), so a dict that
overwrites on collision silently keeps only the last one. Merge duplicate keys instead.
"""
import re

_TOK = re.compile(r'"((?:[^"\\]|\\.)*)"|(\{)|(\})|(//[^\n]*)|(\S+)')


def parse(text):
    root, stack, key = {}, [], None
    cur = root
    for m in _TOK.finditer(text):
        s, ob, cb, com, bare = m.groups()
        if com is not None:
            continue
        tok = s if s is not None else bare
        if ob:
            nxt = cur.get(key)
            if not isinstance(nxt, dict):
                nxt = {}
                cur[key] = nxt
            stack.append(cur)
            cur = nxt
            key = None
        elif cb:
            cur = stack.pop()
            key = None
        elif key is None:
            key = tok
        else:
            cur[key] = tok
            key = None
    return root
