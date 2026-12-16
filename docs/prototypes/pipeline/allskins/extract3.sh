#!/bin/zsh
# The paint data, the bespoke skin art, and Valve's own renders.
#
#   materials/.../paints/vmats/  the per-kit material: colours, pattern, transform. Also
#                                dumps the pattern art itself, flat, beside each vmat.
#   weapons/paints/              the per-kit composite RECIPE. Holds the seed-varied RANGES
#                                (pattern rotation and offset min/max) - CS:GO's
#                                pattern_rotate_start/end by another name - and IS the
#                                material for the ~400 bespoke skins that have no vmat.
#   items/assets/paintkits/      those bespoke skins' albedo, paint-by-number mask, normal
#                                and roughness, which do not live with the patterns.
#   panorama/.../default_generated/  Valve's OWN composite of every (weapon, kit) pair at
#                                three wear levels. Ground truth to check renders against,
#                                and an availability list owing nothing to any database.
set -e
HERE="${0:A:h}"
VPK="${CS2_VPK:-$HOME/Library/Application Support/Steam/steamapps/common/Counter-Strike Global Offensive/game/csgo/pak01_dir.vpk}"
CLI="${VRF:-$HERE/vrf/Source2Viewer-CLI}"
T=${1:-4}

"$CLI" -i "$VPK" -o "$HERE/vmats"    -d -f "materials/models/weapons/customization/paints/vmats/" --threads $T >/dev/null
"$CLI" -i "$VPK" -o "$HERE/vcompmat" -d -f "weapons/paints/"                --threads $T >/dev/null
"$CLI" -i "$VPK" -o "$HERE/pkassets" -d -f "items/assets/paintkits/"        --threads $T >/dev/null
"$CLI" -i "$VPK" -o "$HERE/icons"    -d -f "panorama/images/econ/default_generated/" --threads $T >/dev/null
echo DONE
