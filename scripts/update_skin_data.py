#!/usr/bin/env python3
# Refreshes the skin data we derive from the CS2 game files, using ByMykel/CSGO-API
# (community-maintained JSON regenerated from items_game.txt + localization files):
#
#   - const.json "skins"  (paint index -> skin name) - adds new paint kits, fixes renames
#   - const.json "items"  (defindex   -> item name) - weapons that have skins, plus
#     collectibles (medals, coins, pins), crates/capsules, keys and agents, which all flow
#     through the same defindex -> name lookup when an inventory is decoded
#   - const.json "agents" (the defindexes that are agents)
#   - wwwroot/float-ranges.json (paint index -> [min_float, max_float]) - the wear range
#     each paint kit can roll; the inventory page dims the unreachable parts of its
#     float bars with this.
#   - stickers.json (sticker/keychain/patch id -> {name, image}, and highlight reel index ->
#     {event, name, image} for tournament souvenir charms) - the server loads this to
#     name and illustrate the stickers, charms and patches on each item, attaching the resolved
#     name + image to every decal in the API response. The decoded item only carries the
#     numeric sticker_id (and, for Sticker Slabs, a wrapped sticker id); this is the lookup.
#
# Run from the repo root: python3 scripts/update_skin_data.py
# The script prints every change it makes; review the diff before committing. .github/workflows/skin-data.yml
# runs it every evening and opens a pull request with what is new.

import json
import re
import sys
import urllib.error
import urllib.request

SOURCE = 'https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/skins.json'
# Non-weapon items whose names the server also resolves by defindex. Each entry's id
# has the form "<kind>-<defindex>" (e.g. "collectible-5270", "crate-4001").
EXTRA_ITEM_SOURCES = [
    'https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/collectibles.json',
    'https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/crates.json',
    'https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/keys.json',
    'https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/agents.json',
]
# Of those, the kinds Steam gives an inspect link, and so the ones that can be looked up on their
# own and want a picture there. A case or a key cannot.
INSPECTABLE_KINDS = ('agent', 'collectible')
CONST_PATH = 'const.json'
RANGES_PATH = 'wwwroot/float-ranges.json'
# Server-side, repo-root catalog (like stickers.json): the item page's decoded item carries
# no image, so the server resolves one here. Keyed "<weapon_id>_<paint_index>" because a paint
# kit (e.g. Case Hardened, idx 44) spans many weapons with a different image on each. The things
# with no paint that can still be inspected - weapons with no finish, agents, medals, coins, pins -
# are "<defindex>_0".
SKIN_IMAGES_PATH = 'skin-images.json'
# The weapons with no finish on them, stock guns and vanilla knives alike: pictures of their own, and
# the way to tell when a skin has been handed its weapon's picture in place of its own, which
# SKIN_IMAGE_FIXES mends.
BASE_WEAPONS_SOURCE = (
    'https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/base_weapons.json')
# Skins that Steam itself pictures with no finish: Dual Berettas | Retribution, MAC-10 | Curse,
# P90 | Desert Warfare, USP-S | Orion and CZ75-Auto | Poison Dart, the five taken out of the
# Huntsman case that are still in its collection. Its market answers with the bare weapon's icon
# for every wear of them, and the source reads its pictures off the market, so it repeats them.
# Each gets the icon CS:GO shipped for it instead, which Steam's file CDN still serves: an older
# render than its neighbours', and a plain file that takes no size suffix, but the painted gun.
# The icon's name and hash are the skin's line in a CS:GO-era scripts/items/items_game_cdn.txt
# (SteamDatabase/GameTracking-CSGO at 108f1682). A run says when Steam has mended one of these,
# and when it has broken another.
OLD_ICONS = 'https://cdn.steamstatic.com/apps/730/icons/econ/default_generated/'
SKIN_IMAGE_FIXES = {
    '2_307': ('weapon_elite_cu_retribution', '8527b45e34039b45dea9d304bb5892a1d0de5268'),
    '17_310': ('weapon_mac10_cu_mac10_decay', 'eaddf6ddfa5975248fc134ccfc523ab11bf97070'),
    '19_311': ('weapon_p90_cu_p90_scorpius', '8f1bc2f6afc4e7f9ffb7a451252461f5a1df07ad'),
    '61_313': ('weapon_usp_silencer_cu_usp_spitfire', '883b877a8a57c9dd1128f2550ddd694d959f3150'),
    '63_315': ('weapon_cz75a_am_nitrogen', 'ea1d17f7e0ba9fa71126a46b3ba99bf258dffe25'),
}
# Lives at the repo root next to const.json (loaded by the server), not under wwwroot:
# the browser no longer downloads the whole catalog - the server resolves each decal and
# sends only the handful of names/images an inventory actually uses.
STICKERS_PATH = 'stickers.json'
# Applied stickers and charms only carry a numeric kit id in the decoded item; resolve it
# to a name + thumbnail here. Each entry is keyed by `def_index`, which is exactly the
# `sticker_id` the Game Coordinator reports. The prefix is stripped because the thumbnail
# already signals what kind of decal it is ("Sticker | Shooter" -> "Shooter").
STICKER_SOURCES = [
    ('stickers', 'Sticker | ',
     'https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/stickers.json'),
    ('keychains', 'Charm | ',
     'https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/keychains.json'),
    # What an agent wears. A patch is a sticker kit in the game files and shares the stickers'
    # id space, but it is its own item with its own name and price, so it gets its own map.
    ('patches', 'Patch | ',
     'https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/patches.json'),
]
# The highlight reels on tournament souvenir charms, which keychains.json leaves out.
HIGHLIGHTS_SOURCE = 'https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/highlights.json'


# The page's Content-Security-Policy lets images load only from Steam (img-src *.steamstatic.com), so a
# picture anywhere else - the image tracker's GitHub copies, which stand in until Steam has an address
# for a new sticker - would draw as a broken image. Leave it out and the page shows its placeholder;
# the next run picks the Steam address up once there is one.
def steam_image(url):
    return url if re.match(r'https://[^/]+\.steamstatic\.com/', url or '') else ''


def strip_prefix(name, prefix):
    return name[len(prefix):] if name.startswith(prefix) else name


# Merge a key -> name map, reporting additions and renames. Game data wins on
# conflict: const.json drift (typos, renamed weapons) gets corrected.
def merge(mapping, key, name, label):
    if key not in mapping:
        print(f'  + {label} {key}: {name}')
        mapping[key] = name
    elif mapping[key] != name:
        print(f'  ~ {label} {key}: {mapping[key]} -> {name}')
        mapping[key] = name


# Integer-like keys ascending first, then the rest in insertion order - the
# ordering JS objects impose, which is what previously wrote these files.
def numeric_key_order(mapping):
    return dict(sorted(mapping.items(),
                       key=lambda kv: (0, int(kv[0])) if kv[0].isdigit() else (1, 0)))


# The longest opening every one of the strings shares - which is what the first and the last of
# them, in order, share.
def common_prefix(strings):
    first, last = min(strings), max(strings)
    length = 0
    while length < len(first) and first[length] == last[length]:
        length += 1
    return first[:length]


def fetch_json(url):
    try:
        with urllib.request.urlopen(url) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        print(f'Failed to fetch {url}: HTTP {error.code}', file=sys.stderr)
        sys.exit(1)


# The skins that have the same picture as another, in groups.
def shared_pictures(images):
    holders = {}
    for key, image in images.items():
        holders.setdefault(image, []).append(key)
    return [keys for keys in holders.values() if len(keys) > 1]


source_skins = fetch_json(SOURCE)
print(f'Fetched {len(source_skins)} weapon-skin entries')

with open(CONST_PATH, encoding='utf-8') as f:
    const_data = json.load(f)
const_data.setdefault('skins', {})
const_data.setdefault('items', {})
agents = set()

float_ranges = {}
skin_images = {}
skin_names = {}
conflicts = []

for skin in source_skins:
    paint_index = skin.get('paint_index')
    weapon = skin.get('weapon') or {}
    weapon_id = weapon.get('weapon_id')
    if paint_index:
        paint_index = str(paint_index)
        pattern_name = (skin.get('pattern') or {}).get('name')
        if pattern_name:
            merge(const_data['skins'], paint_index, pattern_name, 'skin')
        min_float = skin.get('min_float')
        max_float = skin.get('max_float')
        range_ = [0 if min_float is None else min_float,
                  1 if max_float is None else max_float]
        existing = float_ranges.get(paint_index)
        if existing is not None and existing != range_:
            conflicts.append(f'{paint_index}: {existing} vs {range_}')
        float_ranges[paint_index] = range_
        if weapon_id is not None and steam_image(skin.get('image')):
            skin_images[f'{weapon_id}_{paint_index}'] = skin['image']
            skin_names[f'{weapon_id}_{paint_index}'] = skin.get('name')
    if weapon_id is not None and weapon.get('name'):
        merge(const_data['items'], str(weapon_id), weapon['name'], 'item')

if conflicts:
    # Has never happened in practice; a paint kit has one wear range by definition.
    print('WARNING: conflicting float ranges for paint indexes:\n  '
          + '\n  '.join(conflicts), file=sys.stderr)

# One picture for two skins is the wrong picture for one of them: a skin's icon is a file of its
# own, named for its weapon and its paint kit. Six knife finishes are two paint kits apiece (Forest
# DDPAT 5 and 1478, Crimson Web 12 and 1479, Blue Steel 42 and 1480, Stained 43 and 1481, Case
# Hardened 44 and 1482, Boreal Forest 77 and 1483). A knife is of either kit and the two are drawn
# differently, but they go by one name on Steam's market, and the market is where the source's
# pictures come from: ByMykel/counter-strike-image-tracker asks it for a name and files the answer
# under every icon that goes by that name. The market answers with the newer kit's icon, so the
# older kit's entry is given it too whenever that entry is filled again: 23 of the 120 knives and
# finishes so far. Nothing fetched here has the older kit's own picture any more. This table has
# it, from before the newer kits came, so it is read before it is written: a skin handed a picture
# that another skin is handed too keeps the one the table has for it, if that one is no other
# skin's. With the table gone, a run can only say which skins share a picture; their own are in
# this file's history. Only the painted skins are in hand at this point, and it has to stay so:
# medals and pins do share pictures.
try:
    with open(SKIN_IMAGES_PATH, encoding='utf-8') as f:
        own_images = json.load(f)
except FileNotFoundError:
    own_images = {}
given = set(skin_images.values())
kept = [key for keys in shared_pictures(skin_images) for key in keys
        if key in own_images and own_images[key] not in given]
for key in kept:
    skin_images[key] = own_images[key]
if kept:
    print(f'Kept the table\'s own picture for {len(kept)} skins the source pictures as another: '
          + ' '.join(kept))
still_shared = shared_pictures(skin_images)
if still_shared:
    print('WARNING: one picture for two skins, and the table has none of its own to keep. One of '
          'each is wrong:\n  '
          + '\n  '.join(' '.join(keys) for keys in still_shared), file=sys.stderr)

for source in EXTRA_ITEM_SOURCES:
    entries = fetch_json(source)
    print(f'Fetched {len(entries)} entries from {source.rsplit("/", 1)[-1]}')
    for entry in entries:
        kind, _, defindex = (entry.get('id') or '').rpartition('-')
        if defindex.isdigit() and entry.get('name'):
            merge(const_data['items'], defindex, entry['name'], 'item')
            if kind in INSPECTABLE_KINDS and steam_image(entry.get('image')):
                skin_images.setdefault(f'{defindex}_0', entry['image'])
            if kind == 'agent':
                agents.add(int(defindex))

const_data['skins'] = numeric_key_order(const_data['skins'])
const_data['items'] = numeric_key_order(const_data['items'])
# The definitions that are agents: the server names their rarity tiers as the game does
# ("Master", where a weapon of the same tier is "Covert").
const_data['agents'] = sorted(agents)
# The skins whose own icon Steam has lost (SKIN_IMAGE_FIXES). An inventory card draws the icon
# Steam sends with the item, not the catalog's picture, so the server has to be told which icons
# to set aside for the catalog's.
const_data['unpainted_icons'] = list(SKIN_IMAGE_FIXES)

with open(CONST_PATH, 'w', encoding='utf-8') as f:
    f.write(json.dumps(const_data, ensure_ascii=False, indent=2) + '\n')
with open(RANGES_PATH, 'w', encoding='utf-8') as f:
    f.write(json.dumps(numeric_key_order(float_ranges),
                       ensure_ascii=False, separators=(',', ':')) + '\n')
print(f'Wrote {len(const_data["skins"])} skins / {len(const_data["items"])} items to {CONST_PATH}')
print(f'Wrote {len(float_ranges)} float ranges to {RANGES_PATH}')

# Rebuilt fresh each run (like the float ranges) rather than merged: the kit -> name/image
# map is fully derived from the game files, so there is no local data to preserve.
sticker_data = {}
for group, prefix, url in STICKER_SOURCES:
    entries = fetch_json(url)
    print(f'Fetched {len(entries)} {group}')
    mapping = {}
    for entry in entries:
        def_index = entry.get('def_index')
        name = entry.get('name')
        if def_index is None or not name:
            continue
        mapping[str(def_index)] = {
            'name': strip_prefix(name, prefix),
            'image': steam_image(entry.get('image')),
        }
    sticker_data[group] = numeric_key_order(mapping)

# A tournament's souvenir charm is one charm (kc_aus2025, ...) carrying a highlight reel, and the reel
# is what it is named and sold by: "Souvenir Charm | Austin 2025 Highlight | chopper Double Kill". The
# reel's index is the charm's highlight_reel field, and is each entry's def_index here.
highlights = {}
for entry in fetch_json(HIGHLIGHTS_SOURCE):
    def_index = entry.get('def_index')
    parts = (entry.get('market_hash_name') or '').split(' | ', 2)
    if def_index is None or len(parts) != 3 or parts[0] != 'Souvenir Charm':
        continue
    highlights[str(def_index)] = {'event': parts[1], 'name': parts[2], 'image': steam_image(entry.get('image'))}
print(f'Fetched {len(highlights)} highlights')
sticker_data['highlights'] = numeric_key_order(highlights)

with open(STICKERS_PATH, 'w', encoding='utf-8') as f:
    f.write(json.dumps(sticker_data, ensure_ascii=False, separators=(',', ':')) + '\n')
print(f'Wrote {len(sticker_data["stickers"])} stickers / '
      f'{len(sticker_data["keychains"])} keychains / '
      f'{len(sticker_data["patches"])} patches / '
      f'{len(sticker_data["highlights"])} highlights to {STICKERS_PATH}')

# A skin pictured as its bare weapon is one Steam has lost the icon of (see SKIN_IMAGE_FIXES).
# Steam's name for an economy image follows the icon's path in the game's files, so pictures from
# one folder have names that open alike: the bare weapons share an opening no painted skin has.
base_weapons = fetch_json(BASE_WEAPONS_SOURCE)
bare_images = [entry['image'] for entry in base_weapons
               if '/economy/image/' in (entry.get('image') or '')]
bare_prefix = common_prefix(bare_images) if bare_images else ''
unpainted = {key for key, image in skin_images.items()
             if bare_prefix and image.startswith(bare_prefix)}
# A handful is Steam's doing. A large share is the names no longer working this way, and a check
# that says nothing must not pass for one that found nothing.
if not bare_prefix or len(unpainted) > len(skin_images) // 10:
    print('WARNING: could not look for skins pictured as their bare weapon - the bare weapons\' '
          f'pictures no longer stand apart ({len(bare_images)} of them, {len(unpainted)} skins '
          'alike). Look at the new skins\' pictures by hand.', file=sys.stderr)
else:
    mended = sorted(key for key in SKIN_IMAGE_FIXES if key in skin_images and key not in unpainted)
    if mended:
        print('NOTE: the source no longer pictures these as their bare weapon. Check its picture '
              'and drop the fix:\n  '
              + '\n  '.join(f'{key} {skin_names.get(key)}: {skin_images[key]}' for key in mended),
              file=sys.stderr)
    unfixed = sorted(unpainted - SKIN_IMAGE_FIXES.keys())
    if unfixed:
        print('WARNING: pictured as the bare weapon, with no finish. Give each a picture in '
              'SKIN_IMAGE_FIXES:\n  '
              + '\n  '.join(f'{key} {skin_names.get(key)}' for key in unfixed), file=sys.stderr)
# Applied whatever the check made of them: a fix is taken out by hand, not by a check going quiet.
for key, (icon, sha1) in SKIN_IMAGE_FIXES.items():
    skin_images[key] = f'{OLD_ICONS}{icon}_light_large.{sha1}.png'
print(f'Replaced {len(SKIN_IMAGE_FIXES)} skin images Steam shows without their finish')
# The bare weapons themselves go in last: to the check above, each would be a skin with no finish.
skin_images.update({f'{entry["def_index"]}_0': entry['image'] for entry in base_weapons
                    if entry.get('def_index') is not None and steam_image(entry.get('image'))})

with open(SKIN_IMAGES_PATH, 'w', encoding='utf-8') as f:
    f.write(json.dumps(skin_images, ensure_ascii=False, separators=(',', ':')) + '\n')
print(f'Wrote {len(skin_images)} skin images to {SKIN_IMAGES_PATH}')
