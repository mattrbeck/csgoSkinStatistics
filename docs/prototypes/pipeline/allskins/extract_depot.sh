#!/bin/zsh
# Take out of the game's archives what the 3D renderer is built from. depot_plan.py says how to
# fetch the archives; render/README.md says when to run this. Into <depot>/extract:
#
#   game          weapon models as glTF with their materials and textures, every gun's legacy
#                 composite inputs (customization/<gun>/, not paints/) and the bare weapons' materials
#   game_icon     the same models, and the gloves', with the pose their inventory icon is taken in
#   vmats         the per-finish material, with the pattern art flat beside it
#   vcompmat      the per-finish composite recipe
#   templates     the workshop templates those recipes stand on, as text
#   pkassets      the bespoke finishes' own art
#   pkassets_raw  the art of the newer gloves (volatile_02), undecoded: their shader does that
#   glovepaint, glovemat   the older gloves' materials
#   stickermat    every sticker's material and pictures (9 GB, most of the time this takes)
#   stickerillum  the self-lit stickers' masks, which stickermat loses
#   charms        the charms' models, materials, pictures and how they swing
#   shaders       the gloves' shader, whose own expressions set its uniforms
#   icons         Valve's composite of every (weapon, finish) at three wears: for the checks
#   cs2out        items_game, the icon cameras, the English strings
#
# The tools add folders of their own as they run (vmdl_dump, vm_graph, vm_idle) and do not look
# again once a file is there. So after a game update extract into an empty folder, not over this one.
#
#   ./extract_depot.sh [threads] [pass ...]     CS2_DEPOT, CS2_EXTRACT: other folders
set -e
DEPOT="${CS2_DEPOT:-$HOME/code/cs2-depot}"
VPK="$DEPOT/depot/game/csgo/pak01_dir.vpk"
CLI="${VRF:-$DEPOT/bin/vrf/Source2Viewer-CLI}"
OUT="${CS2_EXTRACT:-$DEPOT/extract}"
T=${1:-6}
shift 2>/dev/null || true
PASSES=($@); (( $#PASSES )) || PASSES=(schema game cust bare poses vmats vcompmat templates pkassets gloves glovesraw charms shaders icons stickers illum)
GLTF=(--gltf_export_format gltf --gltf_export_materials --gltf_export_extras)

list() { "$CLI" -i "$VPK" -l -f "$1" | cut -d' ' -f1 | tr '\\' '/'; }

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
    # the unpainted materials: scopes, lenses, straps, shells. After game, whose few copies of them
    # it writes over: those have lost their alpha
    bare)     run game "materials/models/weapons/v_models/,materials/models/weapons/shared/" ;;
    vmats)    run vmats "materials/models/weapons/customization/paints/vmats/" ;;
    vcompmat) run vcompmat "weapons/paints/,gloves/paints/" ;;
    pkassets) run pkassets "items/assets/paintkits/" ;;
    # each model's one held pose; a glove names its own
    poses)    run game_icon "weapons/models/" -e vmdl_c --gltf_export_format gltf --gltf_animation_list inventory_icon
              run game_icon "agents/models/shared/arms/glove_" -e vmdl_c --gltf_export_format gltf --gltf_animation_list icon_pose ;;
    # they do not decompile, so their DATA block is printed instead
    templates) mkdir -p "$OUT/templates/data"
              for t in $(list "workshop/paintkits/templates/" | grep '_template\.vmat_c$'); do
                "$CLI" -i "$VPK" -f "$t" -b DATA 2>/dev/null | sed -n '/^<!-- kv3/,$p' > "$OUT/templates/data/${t:t:r}.kv3"
              done
              run templates "workshop/paintkits/templates/" -e vmat_c,vcompmat_c ;;
    gloves)   run glovepaint "gloves/paints/,gloves/textiles/" -e vmat_c      # one finish's material is among the textiles
              run glovemat "characters/models/shared/arms/glove_" -e vmat_c ;;
    # after pkassets and templates, whose materials name the pictures that lie outside their folder
    glovesraw) V2=items/assets/paintkits/volatile_02
              run pkassets_raw "$V2/" -e vtex_c --texture_decode_flags none
              sed -nE 's/^[[:space:]]*"Texture[^"]+"[[:space:]]+"([^"]*)_[A-Za-z0-9]+\.png"[[:space:]]*$/\1.vtex_c/p' "$OUT/pkassets/$V2"/**/*.vmat "$OUT/templates/workshop/paintkits/templates/glove_compositor.vmat" | grep -v "^$V2/" | sort -u \
                | while read -r t; do run pkassets_raw "$t" --texture_decode_flags none; done ;;
    charms)   run charms/model "weapons/keychains/" -e vmdl_c --gltf_export_format gltf --gltf_export_animations
              run charms/mat "weapons/keychains/,workshop/keychains/" -e vmat_c
              run charms/raw "weapons/keychains/,items/assets/keychains/,workshop/keychains/" -e vtex_c
              mkdir -p "$OUT/charms/phys"; "$CLI" -i "$VPK" -f "weapons/keychains/" -e vmdl_c -b PHYS > "$OUT/charms/phys/all.txt" ;;
    shaders)  "$CLI" -i "${VPK:h}/shaders_vulkan_dir.vpk" -o "$OUT/shaders_raw" -f "shaders/vfx/csgo_customglove_vulkan_50_features.vcs" >/dev/null
              mkdir -p "$OUT/shaders"; "$CLI" -i "$OUT/shaders_raw/shaders/vfx/csgo_customglove_vulkan_50_features.vcs" -d -o - > "$OUT/shaders/customglove_features.txt" ;;
    stickers) run stickermat "stickers/" -e vmat_c ;;
    # after stickers; one at a time, since a list of them is too long for one filter
    illum)    grep -rl --include='*.vmat' '"g_bSelfIllumSticker0"[[:space:]]*"1"' "$OUT/stickermat/stickers" | tr '\n' '\0' | xargs -0 grep -h '"TextureNormalRoughnessSticker0"' \
                | sed -nE 's/.*"(stickers\/[a-z0-9_\/]*)_NormalRoughnessSticker0\.png".*/\1.vtex_c/p' | sort -u \
                | xargs -P $T -I{} "$CLI" -i "$VPK" --vpk_filepath {} -e vtex_c -o "$OUT/stickerillum" -d --texture_decode_flags none > /dev/null ;;
    icons)    run icons "panorama/images/econ/default_generated/" ;;
    schema)   run cs2out "scripts/items/,scripts/weapons.vdata_c,items/inventory_image_data,resource/csgo_english.txt" ;;
    *) echo "unknown pass $p"; exit 1 ;;
  esac
done
du -sh "$OUT"/* 2>/dev/null
echo DONE
