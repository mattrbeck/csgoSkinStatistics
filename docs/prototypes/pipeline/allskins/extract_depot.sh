#!/bin/zsh
# Decompile what the renderer reads out of a depot fetched as depot_plan.py describes.
# The same passes as extract.sh and extract3.sh, against ~/code/cs2-depot instead of a Steam
# install, and into one tree outside the repo:
#
#   extract/game      weapon models as glTF with their materials and textures, and every
#                     gun's legacy composite inputs (customization/<gun>/, not paints/)
#   extract/vmats     the per-kit material, with the pattern art flat beside it
#   extract/vcompmat  the per-kit composite recipe
#   extract/pkassets  the bespoke skins' own art
#   extract/icons     Valve's composite of every (weapon, kit) at three wears
#   extract/cs2out    items_game, the icon cameras, the English strings
#
#   ./extract_depot.sh [threads] [pass ...]     passes: game cust vmats vcompmat pkassets icons schema
set -e
DEPOT="${CS2_DEPOT:-$HOME/code/cs2-depot}"
VPK="$DEPOT/depot/game/csgo/pak01_dir.vpk"
CLI="${VRF:-$DEPOT/bin/vrf/Source2Viewer-CLI}"
OUT="$DEPOT/extract"
T=${1:-6}
shift 2>/dev/null || true
PASSES=(${@:-game cust vmats vcompmat pkassets icons schema})
GLTF=(--gltf_export_format gltf --gltf_export_materials --gltf_export_extras)

run() {   # run <out dir> <filter> [extra flags]
  local out=$1 filter=$2; shift 2
  echo "=== ${filter[1,90]} -> ${out:t}"
  "$CLI" -i "$VPK" -o "$OUT/$out" -d -f "$filter" --threads $T -q "$@" 2>&1 | tail -4
}

for p in $PASSES; do
  case $p in
    game)     run game "weapons/models/,agents/models/shared/arms/" $GLTF ;;
    # Directory by directory on purpose: customization/ also holds paints/, 2.3 GB of
    # pattern art that the vmats pass already writes out.
    cust)     run game "$("$CLI" -i "$VPK" -l -f "materials/models/weapons/customization/" | cut -d' ' -f1 | tr '\\' '/' \
                  | awk -F/ '$5 == "paints" {next} NF > 5 {print $1"/"$2"/"$3"/"$4"/"$5"/"; next} {print}' | sort -u | paste -sd, -)" ;;
    vmats)    run vmats "materials/models/weapons/customization/paints/vmats/" ;;
    vcompmat) run vcompmat "weapons/paints/,gloves/paints/" ;;
    pkassets) run pkassets "items/assets/paintkits/" ;;
    icons)    run icons "panorama/images/econ/default_generated/" ;;
    schema)   run cs2out "scripts/items/,scripts/weapons.vdata_c,items/inventory_image_data,resource/csgo_english.txt" ;;
    *) echo "unknown pass $p"; exit 1 ;;
  esac
done
du -sh "$OUT"/* 2>/dev/null
echo DONE
