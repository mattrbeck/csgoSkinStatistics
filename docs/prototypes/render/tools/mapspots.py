#!/usr/bin/env python3
"""Which spot of a map shows an item best: every light volume of it, scored, for a person to choose from (then into SCENES in mapscene.py).

    python -I mapspots.py <out dir> <map> [how many]     a sheet of the best views and a list of them

A good spot has the sun on the side of the item one sees. Whether the sun gets there is in the map: a table of its shadow at every
light probe (env_light_probe_volume_atlas_dlshd, one channel to a lamp, the sun's by its bakedshadowindex; 1 is in the shade), taken out with

    Source2Viewer-CLI -i <map>.vpk -o extract/mapscene/dlshd/<map> -d -f "maps/<map>/lightmaps/env_light_probe_volume_atlas_dl"

A gun in the hand shows its left side and its back, so the viewer has the sun behind the left shoulder: 20 to 65 degrees round from
straight behind. Of those ways the one with the most to see in it is taken. Where there is no sun (an overcast map, a room), the way in
which the side one sees takes the most light from its surroundings.
"""
import glob
import os
import re
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mapscene as M  # noqa: E402


def load(name):
    folder = os.path.join(M.MAPS, name, 'maps', name); ents = [e for f in glob.glob(os.path.join(folder, 'entities', '*.vents')) for e in M.entities(f)]
    return ents, {int(re.search(r'_f(\d+)\.exr$', f)[1]): f for f in glob.glob(os.path.join(folder, 'cubemaps', 'env_cubemap_array_f*.exr'))}


def sun_of(ents):
    for e in ents:
        if e.get('classname') == 'light_environment' and e.get('enabled', 'true') == 'true' and float(e['brightness']) > 0:
            pi, ya = (np.radians(x) for x in M.nums(e['angles'])[:2]); d = np.array([-np.cos(pi) * np.cos(ya), -np.cos(pi) * np.sin(ya), np.sin(pi)]); return d, int(float(e.get('bakedshadowindex', 0) or 0))
    return None, 0


def place(ents, at):
    """The nearest place the game has a name for, and how far off its middle is: past 900 or so a volume is mostly scenery nobody gets to."""
    near = [(float(np.linalg.norm(np.asarray(M.nums(e['origin'])) - at)), e.get('place_name', '?')) for e in ents if e.get('classname') == 'env_cs_place']; d, n = min(near) if near else (0., '?'); return n, round(d)


def interest(pic):
    """How much there is to see in a view, as the page has it: out of focus. Contrast that survives the blur, colour, and not too dark or burnt."""
    b = np.stack([gaussian_filter(pic[..., i], 3) for i in range(3)], -1); l = b @ M.LUM; c = b.max(-1) - b.min(-1)
    return float(l.std() * 2.2 + np.abs(np.diff(l, axis=1)).mean() * 12 + c.mean() * 0.8 - abs(l.mean() - 0.42) * 0.9 - (l > 0.97).mean())


def views(name):
    ents, cubes = load(name); sun, ch = sun_of(ents); az = np.degrees(np.arctan2(-sun[1], sun[0])) % 360 if sun is not None else None; out = []
    post = [e for e in ents if e.get('classname') == 'post_processing_volume' and e.get('startdisabled') != 'true' and 'pet_post' not in e.get('targetname', '')]; post = ([e for e in post if e.get('master') == 'true'] or post or [{}])[0]
    lo, hi = float(post.get('minexposure', 1)), float(post.get('maxexposure', 1)); file = re.search(r'lighting/postprocessing/([\w/. -]+)\.vpost', post.get('postprocessing', '')); tone = M.Tone(file[1] if file else M.PLAIN)
    for v in (e for e in ents if e.get('classname') == 'env_combined_light_probe_volume'):
        i = int(v['array_index'])
        if i not in cubes: continue
        a = M.rgb_of(cubes[i]); band = a[int(a.shape[0] * .27):int(a.shape[0] * .73)] @ M.LUM; E = float(np.clip(0.4 / np.exp(np.log(band + 1e-3).mean()), lo, hi)); amb = np.asarray(M.ambient_of(M.shrink(a, 64, 32))); at = np.asarray(M.nums(v['origin']))
        got = M.sunlit(name, v, ch) if sun is not None else 0.
        ways = [(az - 180 - d) % 360 for d in (20, 30, 40, 50, 60)] if got > .5 else range(0, 360, 15); best = None
        for f in ways:
            r = np.radians(f); side = np.array([-np.cos(r), np.sin(r), 0]); n = np.array([*(side[:2] * .9), .43]); lit = float((amb[:, :3] @ n + amb[:, 3]) @ M.LUM) * E      # the light on the side one sees, turned up a little
            pic = np.clip(M.look_out(a * E, f, 0, tone, 160, 120, 60), 0, 1); s = interest(pic) + (.35 if got > .5 else min(lit, .8))
            if best is None or s > best[0]: best = (s, f, pic, lit)
        out.append(dict(at=i, sun=round(got, 2), face=round(best[1]), score=round(best[0], 3), light=round(best[3], 2), place=place(ents, at), z=round(at[2]), pic=best[2]))
    return sorted(out, key=lambda r: -r['score']), az


def main(out, name, top='24'):
    rows, az = views(name); lit = [r for r in rows if r['sun'] > .5]; pick = (lit if az is not None and lit else rows)[:int(top)]; W, H = 320, 240; cols = 6; sheet = Image.new('RGB', (cols * W, -(-len(pick) // cols) * (H + 18))); d = ImageDraw.Draw(sheet)
    for k, r in enumerate(pick):
        x, y = k % cols * W, k // cols * (H + 18); sheet.paste(Image.fromarray((r.pop('pic') * 255).astype(np.uint8)).resize((W - 4, H)), (x, y)); d.text((x + 3, y + H + 2), f"{r['at']} f{r['face']} sun{r['sun']} {r['place'][0]} {r['place'][1]} light{r['light']}", fill='white')
    sheet.save(os.path.join(out, name + '.jpg'), quality=85); print(name, 'sun', None if az is None else round(az), 'volumes', len(rows), 'lit', len(lit), 'half', sum(.2 < r['sun'] < .8 for r in rows))


if __name__ == '__main__': main(*sys.argv[1:])
