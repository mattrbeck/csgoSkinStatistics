#!/usr/bin/env python3
# Says what an update_skin_data.py run changed, as a pull request: a title on the first line, then
# the body. Prints nothing when no change is worth one, which is how .github/workflows/skin-data.yml
# decides whether to open it.
#
# A picture moving from one Steam address to another is the change that is not: it shows the same
# icon, and hundreds of them move at a time. They are counted, and go along with the next real change.
#
# Run from the repo root: python3 scripts/summarize_skin_data.py [git ref to compare with, HEAD]

import json
import subprocess
import sys

BASE = sys.argv[1] if len(sys.argv) > 1 else 'HEAD'
MOST_LISTED = 40


def both(path):
    shown = subprocess.run(['git', 'show', f'{BASE}:{path}'], check=True, capture_output=True).stdout
    with open(path, encoding='utf-8') as f:
        return json.loads(shown), json.load(f)


old_const, const = both('const.json')
old_ranges, ranges = both('wwwroot/float-ranges.json')
old_images, images = both('skin-images.json')
old_decals, decals = both('stickers.json')

added, renamed, removed, filled, lost, reranged = {}, [], [], [], [], []
moved = 0


def add(kind, name):
    added.setdefault(kind, []).append(name)


def compare_pictures(name, before, after):
    global moved
    if before == after:
        return
    if not before:
        filled.append(name)
    elif not after:
        lost.append(name)
    else:
        moved += 1


def names(old, new, kind):
    for key, name in new.items():
        if key not in old:
            add(kind, name)
        elif old[key] != name:
            renamed.append(f'{old[key]} -> {name}')
    removed.extend(f'{kind}: {name}' for key, name in old.items() if key not in new)


names(old_const['items'], const['items'], 'item')
# A finish is listed by the weapons it comes on, below. One with no picture yet is only here.
pictured = {key.partition('_')[2] for key in images}
names(old_const['skins'], {k: v for k, v in const['skins'].items()
                           if k in old_const['skins'] or k not in pictured}, 'finish')


def skin_name(key):
    weapon, _, paint = key.partition('_')
    item = const['items'].get(weapon, weapon)
    return item if paint == '0' else f'{item} | {const["skins"].get(paint, paint)}'


for key in images.keys() | old_images.keys():
    if key in old_images:
        compare_pictures(skin_name(key), old_images[key], images.get(key))
    elif not key.endswith('_0'):
        add('skin', skin_name(key))
    elif key[:-2] in old_const['items']:
        filled.append(skin_name(key))

for paint in ranges.keys() | old_ranges.keys():
    if paint in old_ranges and ranges.get(paint) != old_ranges[paint]:
        reranged.append(f'{const["skins"].get(paint, paint)}: {old_ranges[paint]} -> {ranges.get(paint)}')

for group, kind in (('stickers', 'sticker'), ('keychains', 'charm'), ('patches', 'patch'),
                    ('highlights', 'highlight')):
    before, after = old_decals.get(group, {}), decals.get(group, {})

    def label(entry):
        return f'{entry["name"]} | {entry["event"]}' if 'event' in entry else entry['name']

    names({k: label(v) for k, v in before.items()}, {k: label(v) for k, v in after.items()}, kind)
    for key in before.keys() & after.keys():
        compare_pictures(label(after[key]), before[key]['image'], after[key]['image'])

if not (added or renamed or removed or filled or lost or reranged):
    sys.exit()

ORDER = ('skin', 'finish', 'sticker', 'charm', 'highlight', 'patch', 'item')
PLURAL = {'finish': 'finishes', 'patch': 'patches'}


def count(kind, n):
    return f'{n} {kind if n == 1 else PLURAL.get(kind, kind + "s")}'


# In a code block, because the names are somebody else's text: nothing in one can mention a person,
# link anywhere or start a list.
def listing(heading, lines):
    lines = sorted(line.replace('`', "'") for line in lines)
    more = [f'... and {len(lines) - MOST_LISTED} more'] if len(lines) > MOST_LISTED else []
    return '\n'.join([f'**{heading} ({len(lines)})**', '```', *lines[:MOST_LISTED], *more, '```', ''])


title = [count(kind, len(added[kind])) for kind in ORDER if kind in added]
if title:
    title[0] = title[0].replace(' ', ' new ', 1)
for what, lines in (('removed', removed), ('renamed', renamed), ('pictures lost', lost),
                    ('pictures filled in', filled), ('float ranges changed', reranged)):
    if lines and len(title) < 3:
        title.append(f'{len(lines)} {what}')

print('Skin data: ' + ', '.join(title))
print()
if removed or lost:
    print('**Look at this one closely:** something the site had is gone. That is usually a fault in '
          'the source, not in the game.\n')
for heading, lines in (('Removed', removed), ('Pictures lost', lost),
                       *((f'New {PLURAL.get(kind, kind + "s")}', added.get(kind)) for kind in ORDER),
                       ('Renamed', renamed), ('Float ranges changed', reranged),
                       ('Pictures filled in', filled)):
    if lines:
        print(listing(heading, lines))
if moved:
    print(f'{count("picture", moved)} moved to another Steam address.\n')
if 'skin' in added:
    print('The new skins show their Steam picture and not 3D until their files are built: '
          '`docs/prototypes/render/README.md`.\n')
print('Merging does not put it live. The server reads these files when it starts, so deploy the merge commit.')
