#!/bin/zsh
# Build the source pack (docs/prototypes/pack) from the extracted game files, every step in its order.
#
#   tools/build_pack.sh [--from <step>]
#
# Each step adds to what the one before it wrote, and the first starts the catalogue over from
# the August base (pack/catalog.json, pack/mesh and the pictures they name), which cannot be made
# again: keep it. README.md says when to run this and what comes after.
#   CS2_DEPOT   the game's files (~/code/cs2-depot), with a Python in venv/
#   PLAYWRIGHT, CHROMIUM   a playwright-core folder and a Chromium binary, for the last step
set -e
HERE="${0:A:h}"; cd "$HERE/.."; REPO="${HERE:h:h:h:h}"
DEPOT="${CS2_DEPOT:-$HOME/code/cs2-depot}"; export CS2_EXTRACT="${CS2_EXTRACT:-$DEPOT/extract}"; EX="$CS2_EXTRACT"
PACK="$(cd ../pack && pwd -P)"; [[ -f $PACK/catalog.json ]] || { echo "no August base in $PACK"; exit 1; }
py() { "${PYTHON:-$DEPOT/venv/bin/python}" -I -B "tools/$@"; }

STEPS=(bodies kits textures masks twins posmaps patterns paint gloves gloves3 wear stattrak stickers charms inhand unseen)
bodies()   { py build_pack2.py; }                                             # catalog2.json and mesh2/, from the base
kits()     { py add_kits.py "$REPO/skin-images.json" "$REPO/const.json"; }    # finishes newer than the base: what the site's tables list
textures() { py cs2tex.py; }
masks()    { py add_kit_masks.py "$EX/vmats" "$EX/vcompmat" "$PACK"; }
twins()    { py add_twins.py "$PACK" "$EX" "$REPO/skin-images.json"; }
posmaps()  { py kit_posmap.py "$PACK" "$EX"; }
patterns() { py add_kits.py --patterns; }
paint()    { py cs2paint.py; }                                                # cs2paint.json, which is in git
gloves()   { py build_gloves.py "$PACK" "$EX/glovepaint" "$EX/glovemat"; }
gloves3()  { py build_gloves3.py "$PACK" "$EX"; }
wear()     { py kit_wear.py "$PACK" "$EX"; }                                  # after the last step that adds finishes
stattrak() { py stattrak.py; }
stickers() { py stickers.py; }
charms()   { py charms.py; }
inhand()   { py inhand.py; }
unseen()   { node tools/unseen.mjs "${PLAYWRIGHT:?a playwright-core folder}" "${CHROMIUM:?a Chromium binary}" "$PACK"; }      # the slow one

if [[ $1 == --from ]]; then
  (( $STEPS[(Ie)$2] )) || { echo "no step '$2'; they are: $STEPS"; exit 1; }
  STEPS=($STEPS[$STEPS[(Ie)$2],-1])
fi
for s in $STEPS; do
  echo "=== $s"; t=$SECONDS; $s; echo "--- $s: $(( SECONDS - t )) s"
done
