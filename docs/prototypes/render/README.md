# The 3D item view: adding new skins

When Valve adds skins, an item that has none of these files shows its normal picture, so nothing
is broken until you get to this. Nothing here touches the live site until step 5.

Everything is kept outside the repository:

| | |
|---|---|
| `~/code/cs2-depot` | the game's archives (`depot/`), what is taken out of them (`extract/`), the two programs that do it (`bin/`), and the Python the tools run in (`venv/`) |
| `docs/prototypes/pack` | the source pack: meshes, pictures and one catalogue. Its August base (`catalog.json`, `mesh/` and the pictures they name) **cannot be made again** |
| `wwwroot/r` | what the site sends |

Below, from the repository's root:

```bash
D=~/code/cs2-depot; PY="$D/venv/bin/python -I -B"; R=docs/prototypes/render; G=docs/prototypes/pipeline/allskins
```

### 1. The site's own tables

```bash
python3 scripts/update_skin_data.py
```

The build adds the finishes that `skin-images.json` lists. Commit the change and deploy it as usual.

### 2. Fetch the game's new files

First which files there are, then those that are needed (about 44 GB in all; an archive that has not changed is not fetched again):

```bash
cd $D && bin/depotdownloader/DepotDownloader -app 730 -depot 2347770 -manifest-only -dir depot
bin/depotdownloader/DepotDownloader -app 730 -depot 2347770 -filelist filelist_dir.txt -dir depot
cd - && ${=PY} $G/depot_plan.py $D/depot > $D/filelist.txt
cd $D && bin/depotdownloader/DepotDownloader -app 730 -depot 2347770 -filelist filelist.txt -dir depot; cd -
```

Each fetch leaves a `manifest_2347770_<id>.txt` in `depot/`. Delete the older one: the plan reads the first it finds.

### 3. Take out what the build reads

Always into an empty folder. The tools never look again at a file that is there.

```bash
mv $D/extract $D/extract.old && $G/extract_depot.sh 8
```

Files it could not read are listed in `exceptions.txt` in the folder you started it from. Delete `extract.old`
when step 4 is done; `extract.old/shaders` is worth keeping (the renderer's shaders were written from it).

### 4. Build

```bash
PLAYWRIGHT=<a playwright-core folder> CHROMIUM=<a Chromium binary> $R/tools/build_pack.sh
${=PY} $R/tools/build_site.py docs/prototypes/pack $R wwwroot/r --cache $R/data/sitecache
```

`build_pack.sh` runs its sixteen steps in the one order that works, and `--from <step>` goes on from
one that failed. Read what it prints:

- **A finish it left out** has a recipe the tools do not know. It goes on showing its picture.
- **A new weapon** has to be named in `LATER` in `build_pack2.py`, with its camera in `iconcams.json`
  (`iconcams.py`) and `iconrig.json` (`iconrig.py`), and its first-person graph in `GRAPH` in `inhand.py`.
- **New Dual Berettas, Shadow Daggers, MAC-10 or G3SG1 finishes** go in `current` in `iconera.json`,
  or they are posed as that weapon's older pictures were.
- **A new glove collection** (a folder other than `volatile_02`) needs a look at `build_gloves3.py`.

The light of the maps, the hands of the first-person view and the panel they are chosen in are built apart,
in this order (the head of each tool says what it reads and which files of the game to take out for it):

```bash
${=PY} $R/tools/mapscene.py wwwroot/r/1/m      # only when a map has changed: its file says how to take what it reads out of game/csgo/maps/<map>.vpk
${=PY} $R/tools/mapspots.py <folder> <map>       # to choose a map's spots: a sheet of its captures, the best lit first, with the numbers and facings mapscene.py's list takes
${=PY} $R/tools/firstperson.py                 # after new weapons, gloves or agents, and after build_site.py changed a weapon's mesh
${=PY} $R/tools/setting.py wwwroot/r/1         # after either, and after new gloves; --hands if only firstperson.py ran
```

`firstperson.py` ties each hand and moving part to the corners of the site's own meshes. If a mesh was rebuilt
and it was not, the page falls back to the plain in-hand pose for that weapon.

Then start the site (`wwwroot/r` is what it reads by default) and look at a few of the new items.
`cs2paint.json` is in git and changes with every new finish: commit it.

### 5. Send it

```bash
python3 $R/tools/upload_r2.py wwwroot/r --bucket skinstats-3d --public https://3d.skinstats.app --origin https://skinstats.app
python3 $R/tools/backup_r2.py --bucket skinstats-3d-source
```

Only what is new is sent, and what the live site uses now stays where it is. New items show in 3D within
five minutes, with no deploy. The first command ends with the address for `View3d:Scene`: if it is not
the one the server has, put it there (`View3d__Scene`) and restart the site.

### When something is lost

```bash
python3 $R/tools/backup_r2.py --bucket skinstats-3d-source --restore <an empty folder>
```

brings back the pack, the encoded pictures and the game's shaders, every file checked. Put `pack` at
`docs/prototypes/pack` and `sitecache` at `docs/prototypes/render/data/sitecache`.

The Python is 3.15 with `tools/requirements.txt`; other versions were not tried. Another Pillow may encode
the pictures differently, which makes every one of them a new file to send. The two programs are
[DepotDownloader](https://github.com/SteamRE/DepotDownloader) and
[Source2Viewer-CLI](https://github.com/ValveResourceFormat/ValveResourceFormat).

### What is not part of this

In `docs/prototypes/pipeline`, only `vpk.py`, `gltf.py` and, in `allskins/`, `vdf.py`, `depot_plan.py` and
`extract_depot.sh` are still used. The other scripts made the August base, from CS:GO files that are gone.
They are kept to show how it was made and will not run.

This was last done from the August base and the game files of December 2026, on 2026-12-16, and compared with
what was live then.
