#!/usr/bin/env python3
"""Writes fixtures/: the canned Steam and Skinport answers fixture mode serves.

    python3 scripts/make_fixtures.py        # from the repository root

Fixture mode (`Fixtures:Directory`, see Services/FixtureHttpHandler.cs and `npm run dev:fixtures`)
runs the real app with nothing real behind it: these files stand in for steamcommunity.com and
api.skinport.com. The browser smoke test (e2e/) runs against them, so the output is committed and
this script is deterministic - run it again and nothing should change unless you changed it.

One inventory, owned by 76561198000000001 (vanity "fixture"), built to put one of everything the
page has a code path for on screen:

  - every rarity tier, so the rarity bar has every segment
  - Dopplers of two phases under one market name (priced per phase)
  - a StatTrak item, a Souvenir, a fade, applied stickers (valuable, cheap and scraped), a charm
  - a Sticker Slab on a gun, and an agent wearing a patch
  - items with nothing of their own that stack: cases, keys, graffiti, two copies of a sticker

Ids come from the repository's own catalog (const.json, skin-images.json, stickers.json), so what
the server decodes from each certificate agrees with what Steam's description says about it.

    python3 scripts/make_fixtures.py --large 2000 --out /some/scratch/dir

writes the same inventory padded out to that many items, somewhere else: for measuring what a big
inventory costs the page (render time, DOM size, scrolling), which 41 items cannot show. Three in
four of the extra items are skins, each its own card; the rest are cases and the like in stacks.
It is not committed and nothing tests against it - point a server at it with
`dotnet run --no-launch-profile -- --Fixtures:Directory=/some/scratch/dir --urls=http://127.0.0.1:5199`.
"""

import argparse
import json
import os
import random
import struct

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

_parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
_parser.add_argument("--large", type=int, metavar="N", help="pad the inventory to N items (needs --out)")
_parser.add_argument("--out", metavar="DIR", help="write here instead of fixtures/")
ARGS = _parser.parse_args()
if ARGS.large and not ARGS.out:
    _parser.error("--large needs --out: the committed fixtures/ are what the tests pin")

OUT = os.path.abspath(ARGS.out) if ARGS.out else os.path.join(ROOT, "fixtures")
OWNER = "76561198000000001"
VANITY = "fixture"

CONST = json.load(open(os.path.join(ROOT, "const.json")))
IMAGES = json.load(open(os.path.join(ROOT, "skin-images.json")))
STICKERS = json.load(open(os.path.join(ROOT, "stickers.json")))


# --- protobuf, just enough of it -------------------------------------------------------------
# CEconItemPreviewDataBlock is all varints, plus fixed32 floats inside its stickers.

def varint(n):
    out = bytearray()
    while True:
        byte = n & 0x7F
        n >>= 7
        out.append(byte | (0x80 if n else 0))
        if not n:
            return bytes(out)


def field_varint(number, value):
    return varint(number << 3) + varint(value)


def field_float(number, value):
    return varint((number << 3) | 5) + struct.pack("<f", value)


def field_bytes(number, payload):
    return varint((number << 3) | 2) + varint(len(payload)) + payload


def float_bits(value):
    return struct.unpack("<I", struct.pack("<f", value))[0]


def decal(slot, decal_id, wear=0.0, pattern=None):
    body = field_varint(1, slot) + field_varint(2, decal_id)
    if wear:
        body += field_float(3, wear)
    if pattern is not None:
        body += field_varint(10, pattern)
    return body


def certificate(itemid, defindex, paintindex, rarity, quality, wear, seed,
                kills=None, stickers=(), keychains=(), origin=8):
    """The hex an inspect link carries: a key byte, the item, a four-byte checksum (unverified)."""
    body = field_varint(2, itemid) + field_varint(3, defindex) + field_varint(4, paintindex)
    body += field_varint(5, rarity) + field_varint(6, quality)
    body += field_varint(7, float_bits(wear) if wear else 0) + field_varint(8, seed)
    if kills is not None:
        body += field_varint(9, 0) + field_varint(10, kills)
    for sticker in stickers:
        body += field_bytes(12, sticker)
    body += field_varint(14, origin)  # 8: Found in Crate
    for keychain in keychains:
        body += field_bytes(20, keychain)
    return (b"\x00" + body + b"\x00\x00\x00\x00").hex().upper()


# --- the catalog -----------------------------------------------------------------------------

def item_id(name):
    return next(int(k) for k, v in CONST["items"].items() if v == name)


def skin_id(name, defindex):
    """A finish name is shared across weapons (five paint kits are called Asiimov); the one this
    weapon wears is the one the image catalog has a render of."""
    matches = [int(k) for k, v in CONST["skins"].items()
               if v == name and f"{defindex}_{k}" in IMAGES]
    assert len(matches) == 1, f"{name} on {defindex}: {matches} - give the paint index explicitly"
    return matches[0]


def icon(defindex, paintindex):
    url = IMAGES.get(f"{defindex}_{paintindex}", "")
    return url.rsplit("/", 1)[1] if "/economy/image/" in url else ""


def sticker_id(name):
    return next(int(k) for k, v in STICKERS["stickers"].items() if v["name"] == name)


def keychain_id(name):
    return next(int(k) for k, v in STICKERS["keychains"].items() if v["name"] == name)


def exterior(wear):
    for limit, name in [(0.07, "Factory New"), (0.15, "Minimal Wear"), (0.38, "Field-Tested"),
                        (0.45, "Well-Worn"), (2, "Battle-Scarred")]:
        if wear < limit:
            return name


RARITY = {"Consumer Grade": 1, "Industrial Grade": 2, "Mil-Spec Grade": 3, "Restricted": 4,
          "Classified": 5, "Covert": 6, "Contraband": 7}
RARITY_COLOR = {"Consumer Grade": "B0C3D9", "Industrial Grade": "5E98D9", "Mil-Spec Grade": "4B69FF",
                "Restricted": "8847FF", "Classified": "D32CE6", "Covert": "EB4B4B",
                "Contraband": "E4AE39", "Base Grade": "B0C3D9", "High Grade": "4B69FF"}

# --- the inventory ---------------------------------------------------------------------------

assets, descriptions, properties = [], [], []
prices = {}  # (market_hash_name, version) -> dollars
_next = [0]


def add(description, cert=None, copies=1):
    _next[0] += 1
    classid, instanceid = f"31{_next[0]:07d}", "302028390"
    description = {"appid": 730, "classid": classid, "instanceid": instanceid, **description}
    if cert is not None:
        description["actions"] = [{
            "name": "Inspect in Game...",
            "link": "steam://run/730//+csgo_econ_action_preview %propid:6%",
        }]
    descriptions.append(description)
    for _ in range(copies):
        assetid = str(40000000000 + len(assets) + 1)
        assets.append({"appid": 730, "contextid": "2", "assetid": assetid,
                       "classid": classid, "instanceid": instanceid, "amount": "1"})
        if cert is not None:
            properties.append({"assetid": assetid, "asset_properties": [
                {"propertyid": 6, "string_value": cert(int(assetid))}]})


def skin(weapon, finish, rarity, kind, wear, seed, price, *, paintindex=None, star=False,
         stattrak=None, souvenir=False, version=None, stickers=(), keychains=(), defindex=None):
    defindex = defindex if defindex is not None else item_id(weapon)
    paintindex = paintindex if paintindex is not None else skin_id(finish, defindex)
    prefix = ("★ " if star else "") + ("StatTrak™ " if stattrak is not None else "") \
        + ("Souvenir " if souvenir else "")
    name = f"{prefix}{weapon} | {finish}"
    market_name = f"{name} ({exterior(wear)})"
    quality = "★" if star else "StatTrak™" if stattrak is not None else "Souvenir" if souvenir else "Unique"
    quality_number = 3 if star else 9 if stattrak is not None else 12 if souvenir else 4
    description = {
        "name": name, "market_name": market_name, "market_hash_name": market_name,
        "name_color": RARITY_COLOR[rarity],
        "type": f"{prefix}{rarity} {kind}".strip(),
        "icon_url": icon(defindex, paintindex), "icon_url_large": icon(defindex, paintindex),
        "tags": [
            {"category": "Type", "localized_tag_name": kind},
            {"category": "Quality", "localized_tag_name": quality},
            {"category": "Rarity", "localized_tag_name": rarity},
            {"category": "Exterior", "localized_tag_name": exterior(wear)},
        ],
    }
    if stattrak is not None:
        description["descriptions"] = [
            {"name": "stattrak_score", "value": f"StatTrak™ Confirmed Kills: {stattrak:,}"}]
    prices[(market_name, version)] = price
    add(description, cert=lambda itemid: certificate(
        itemid, defindex, paintindex, RARITY[rarity], quality_number, wear, seed,
        kills=stattrak, stickers=stickers, keychains=keychains))


def plain(name, rarity, kind, price, copies=1):
    """Something Steam gives no inspect link: complete as it stands."""
    prices[(name, None)] = price
    add({"name": name, "market_name": name, "market_hash_name": name,
         "name_color": RARITY_COLOR[rarity], "type": f"{rarity} {kind}",
         "icon_url": "", "icon_url_large": "",
         "tags": [{"category": "Type", "localized_tag_name": kind},
                  {"category": "Quality", "localized_tag_name": "Unique"},
                  {"category": "Rarity", "localized_tag_name": rarity}]}, copies=copies)


KATOWICE = [sticker_id("Fnatic | Katowice 2014"), sticker_id("Gold ESL Skull (Foil) | Katowice 2014")]
SHOOTER, SHOOTER_FOIL = sticker_id("Shooter"), sticker_id("Shooter (Foil)")
prices[("Sticker | Fnatic | Katowice 2014", None)] = 850.00
prices[("Sticker | Gold ESL Skull (Foil) | Katowice 2014", None)] = 120.00
prices[("Sticker | Shooter", None)] = 1.20
prices[("Sticker | Shooter (Foil)", None)] = 9.50
prices[("Charm | Lil' Ava", None)] = 14.00

# Gold, alone at the top.
skin("M4A4", "Howl", "Contraband", "Rifle", 0.2012, 300, 5200.00)
# Two phases of one market name; each is priced as itself.
skin("Karambit", "Doppler", "Covert", "Knife", 0.0123, 412, 9000.00, paintindex=415, star=True, version="Ruby")
skin("Karambit", "Doppler", "Covert", "Knife", 0.0311, 77, 1500.00, paintindex=418, star=True, version="Phase 1")
skin("AWP", "Dragon Lore", "Covert", "Sniper Rifle", 0.1689, 512, 7400.00, souvenir=True)
# Four stickers worth far more than nothing: the applied-value case.
skin("AK-47", "Fire Serpent", "Covert", "Rifle", 0.0934, 661, 1900.00, stattrak=1234, stickers=[
    decal(0, KATOWICE[0]), decal(1, KATOWICE[1]), decal(2, SHOOTER_FOIL), decal(3, SHOOTER)])
skin("AWP", "Asiimov", "Covert", "Sniper Rifle", 0.2745, 18, 110.00)
skin("AK-47", "Vulcan", "Covert", "Rifle", 0.1102, 903, 420.00)
skin("M4A1-S", "Hyper Beast", "Covert", "Rifle", 0.3301, 256, 38.00)
# A charm, with its own pattern.
skin("USP-S", "Kill Confirmed", "Covert", "Pistol", 0.0812, 44, 95.00,
     keychains=[decal(0, keychain_id("Lil' Ava"), pattern=4242)])
# A Sticker Slab: a charm with a sticker sealed in it (field 12 of the charm), sold as itself.
prices[("Sticker Slab | Shooter (Foil)", None)] = 12.00
skin("Desert Eagle", "Printstream", "Covert", "Pistol", 0.1544, 730, 58.00,
     keychains=[decal(0, 37) + field_varint(12, SHOOTER_FOIL)])
# One sticker, scraped to 40%.
skin("AK-47", "Redline", "Classified", "Rifle", 0.2233, 7, 31.00, stickers=[decal(0, SHOOTER, wear=0.4)])
skin("AK-47", "Case Hardened", "Classified", "Rifle", 0.3122, 151, 210.00)
skin("Desert Eagle", "Blaze", "Restricted", "Pistol", 0.0091, 90, 640.00)
# A fade: the percentage comes from the seed.
skin("Glock-18", "Fade", "Restricted", "Pistol", 0.0388, 412, 1650.00)
skin("Glock-18", "Candy Apple", "Mil-Spec Grade", "Pistol", 0.0455, 5, 1.90)
skin("MP7", "Forest DDPAT", "Mil-Spec Grade", "SMG", 0.4102, 611, 0.35)
skin("P250", "Boreal Forest", "Mil-Spec Grade", "Pistol", 0.5871, 222, 0.22)
skin("AK-47", "Safari Mesh", "Industrial Grade", "Rifle", 0.2644, 388, 0.48)
skin("MAC-10", "Urban DDPAT", "Industrial Grade", "SMG", 0.1423, 740, 0.12)
skin("P250", "Sand Dune", "Consumer Grade", "Pistol", 0.7812, 129, 0.06)
skin("Nova", "Sand Dune", "Consumer Grade", "Shotgun", 0.6033, 301, 0.05)

# Nothing of their own, so they stack.
plain("Kilowatt Case", "Base Grade", "Container", 0.85, copies=12)
plain("Chroma 3 Case Key", "Base Grade", "Key", 2.60, copies=3)
plain("Sealed Graffiti | GGWP (Battle Green)", "Base Grade", "Graffiti", 0.04, copies=2)

# An unapplied sticker is inspectable, but two copies of it are the same thing.
prices[("Sticker | Shooter (Foil)", None)] = 9.50
add({"name": "Sticker | Shooter (Foil)", "market_name": "Sticker | Shooter (Foil)",
     "market_hash_name": "Sticker | Shooter (Foil)", "name_color": RARITY_COLOR["High Grade"],
     "type": "High Grade Sticker",
     "icon_url": STICKERS["stickers"][str(SHOOTER_FOIL)]["image"].rsplit("/", 1)[1]
     if "/economy/image/" in STICKERS["stickers"][str(SHOOTER_FOIL)]["image"] else "",
     "tags": [{"category": "Type", "localized_tag_name": "Sticker"},
              {"category": "Quality", "localized_tag_name": "Unique"},
              {"category": "Rarity", "localized_tag_name": "High Grade"}]},
    cert=lambda itemid: certificate(itemid, 1209, 0, 3, 4, 0, 0, stickers=[decal(0, SHOOTER_FOIL)]),
    copies=2)

# An agent, and the patch on it: in the certificate's `stickers` like a sticker, sold as a patch.
AGENT = "Sir Bloody Miami Darryl | The Professionals"
CRAZY_BANANA = next(int(k) for k, v in STICKERS["patches"].items() if v["name"] == "Crazy Banana")
prices[(AGENT, None)] = 45.00
prices[("Patch | Crazy Banana", None)] = 2.40
add({"name": AGENT, "market_name": AGENT, "market_hash_name": AGENT,
     "name_color": RARITY_COLOR["Covert"], "type": "Master Agent",
     "icon_url": icon(item_id(AGENT), 0), "icon_url_large": icon(item_id(AGENT), 0),
     "tags": [{"category": "Type", "localized_tag_name": "Agent"},
              {"category": "Quality", "localized_tag_name": "Unique"},
              {"category": "Rarity", "localized_tag_name": "Master"}]},
    cert=lambda itemid: certificate(itemid, item_id(AGENT), 0, 6, 4, 0, 0,
                                    stickers=[decal(0, CRAZY_BANANA)]))

# --- padding, for --large --------------------------------------------------------------------

def pad_to(count):
    """More of the same kinds of thing until the inventory holds `count` items. Seeded, so two runs
    measure the same inventory."""
    rng = random.Random(730)
    # Every weapon/finish pair the image catalog has a render of and const.json has names for.
    pairs = []
    for key in sorted(IMAGES):
        defindex, paintindex = key.split("_")
        if defindex in CONST["items"] and CONST["skins"].get(paintindex) and paintindex != "0":
            pairs.append((int(defindex), int(paintindex)))
    tiers = ["Consumer Grade", "Industrial Grade", "Mil-Spec Grade", "Restricted", "Classified", "Covert"]
    pool = [SHOOTER, SHOOTER_FOIL, KATOWICE[1]]

    extra = count - len(assets)
    stacked = extra // 4
    for _ in range(extra - stacked):
        defindex, paintindex = rng.choice(pairs)
        knife = defindex >= 500
        stickers = [] if knife or rng.random() > 0.2 else [
            decal(slot, rng.choice(pool)) for slot in range(rng.randint(1, 4))]
        skin(CONST["items"][str(defindex)], CONST["skins"][str(paintindex)],
             "Covert" if knife else rng.choices(tiers, weights=[30, 22, 26, 12, 7, 3])[0],
             "Knife" if knife else "Rifle",
             round(rng.uniform(0.001, 0.79), 4), rng.randrange(1000),
             round(rng.lognormvariate(1.5, 2.0), 2) + 0.03,
             paintindex=paintindex, defindex=defindex, star=knife,
             stattrak=None if knife or rng.random() > 0.1 else rng.randrange(5000), stickers=stickers)

    # The rest in stacks of uneven size, the way cases pile up.
    kind = 0
    while len(assets) < count:
        kind += 1
        copies = min(count - len(assets), rng.choice([1, 2, 3, 5, 8, 20, 40]))
        plain(f"Measurement Case {kind}", "Base Grade", "Container", round(rng.uniform(0.03, 4), 2), copies=copies)


if ARGS.large:
    pad_to(ARGS.large)

# --- write -----------------------------------------------------------------------------------


def write(relative, text):
    path = os.path.join(OUT, relative)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def dump(value):
    return json.dumps(value, ensure_ascii=False, indent=1) + "\n"


write(f"inventory/{OWNER}.json", dump({
    "assets": assets, "descriptions": descriptions, "asset_properties": properties,
    "total_inventory_count": len(assets), "success": 1, "rwgrsn": -2}))

profile = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?><profile>
\t<steamID64>{OWNER}</steamID64>
\t<steamID><![CDATA[Fixture Player]]></steamID>
\t<onlineState>offline</onlineState>
\t<privacyState>public</privacyState>
\t<visibilityState>3</visibilityState>
\t<avatarFull><![CDATA[]]></avatarFull>
\t<vacBanned>0</vacBanned>
\t<tradeBanState>None</tradeBanState>
\t<isLimitedAccount>0</isLimitedAccount>
\t<customURL><![CDATA[{VANITY}]]></customURL>
\t<memberSince>July 12, 2015</memberSince>
</profile>
"""
write(f"profiles/{OWNER}.xml", profile)
write(f"profiles/{VANITY}.xml", profile)

write("skinport-items.json", dump([
    {"market_hash_name": name, "version": version, "currency": "USD",
     "suggested_price": round(price * 1.2, 2), "min_price": round(price * 0.95, 2), "quantity": 12}
    for (name, version), price in sorted(prices.items(), key=lambda row: (row[0][0], row[0][1] or ""))]))

window = lambda price, volume: {"min": price, "max": price, "avg": price, "median": price, "volume": volume}
write("skinport-sales.json", dump([
    {"market_hash_name": name, "version": version, "currency": "USD",
     "last_24_hours": window(price, 3), "last_7_days": window(price, 21),
     "last_30_days": window(price, 80), "last_90_days": window(price, 240)}
    for (name, version), price in sorted(prices.items(), key=lambda row: (row[0][0], row[0][1] or ""))]))

print(f"{len(assets)} assets, {len(descriptions)} descriptions, {len(prices)} prices -> {OUT}")
