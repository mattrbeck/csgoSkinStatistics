"""Which of CS2's pak01 archives hold the files the renderer needs.

CS2 no longer has to be installed: the game's content depot (app 730, depot 2347770) can be
fetched anonymously with DepotDownloader. The depot is 68 GB and pak01 is 547 archives of
~105 MB; DepotDownloader takes whole files only, so this reads pak01_dir.vpk (8 MB, fetched
first) and lists the archives that hold anything under the prefixes below.

    DEPOT=~/code/cs2-depot
    DepotDownloader -app 730 -depot 2347770 -manifest-only -dir $DEPOT/depot
    printf 'game/csgo/pak01_dir.vpk\n' > $DEPOT/filelist_dir.txt
    DepotDownloader -app 730 -depot 2347770 -filelist $DEPOT/filelist_dir.txt -dir $DEPOT/depot
    python -I depot_plan.py $DEPOT/depot > $DEPOT/filelist.txt
    DepotDownloader -app 730 -depot 2347770 -filelist $DEPOT/filelist.txt -dir $DEPOT/depot

Pass `-v` for the size of each group instead of the file list.
"""
import glob, os, re, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import vpk

# What extract_depot.sh reads.
WANT = {
    'weapon models': ['weapons/'],      # the charms' too (weapons/keychains/)
    'weapon materials and paints': ['materials/models/weapons/', 'materials/default/'],
    'bespoke skin art': ['items/assets/paintkits/'],
    'recipe templates': ['workshop/'],
    'gloves': ['gloves/', 'agents/models/shared/arms/', 'characters/models/shared/arms/glove_'],
    'schema': ['scripts/items/', 'scripts/weapons.vdata_c', 'resource/csgo_english.txt', 'items/inventory_image_data'],
    'stickers': ['stickers/', 'items/assets/stickers/'],
    'charm art': ['items/assets/keychains/'],
    'first-person poses': ['animation/anims/viewmodel/', 'animation/graphs/viewmodel/', 'animation/skeletons/characters/'],
    "Valve's own composites": ['panorama/images/econ/default_generated/'],
}
# Not here, because only the checks read them: the flat pictures of stickers and charms
# (panorama/images/econ/stickers/, .../keychains/).


def main():
    depot = sys.argv[1]
    verbose = '-v' in sys.argv
    entries = vpk.parse_dir(f'{depot}/game/csgo/pak01_dir.vpk')
    size = {}
    for line in open(glob.glob(f'{depot}/manifest_2347770_*.txt')[0], errors='replace'):
        m = re.match(r'\s*(\d+)\s+\d+\s+[0-9a-f]{40}\s+\d+\s+(.*)$', line)
        if m:
            a = re.search(r'game/csgo/pak01_(\d+)\.vpk$', m.group(2).strip().replace('\\', '/'))
            if a:
                size[int(a.group(1))] = int(m.group(1))
    every = set()
    for group, prefixes in WANT.items():
        mine, payload = set(), 0
        for name, e in entries.items():
            if any(name.startswith(p) for p in prefixes):
                payload += e['length']
                if e['archive'] != 0x7fff:
                    mine.add(e['archive'])
        if verbose:
            print(f'{group:36s} {payload / 1e6:8.1f} MB in {len(mine):3d} archives, {len(mine - every):3d} not already wanted', file=sys.stderr)
        every |= mine
    if verbose:
        print(f'{len(every)} of {len(size)} archives, {sum(size[a] for a in every) / 1e9:.2f} GB', file=sys.stderr)
        return
    print('game/csgo/pak01_dir.vpk\ngame/csgo/shaders_vulkan_dir.vpk\ngame/csgo/shaders_vulkan_005.vpk')      # the second two: the gloves' shader
    for a in sorted(every):
        print(f'game/csgo/pak01_{a:03d}.vpk')


if __name__ == '__main__':
    main()
