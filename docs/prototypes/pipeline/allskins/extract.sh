#!/bin/zsh
# Pull the geometry and composite inputs the 63 paintable items need out of pak01_dir.vpk.
#
# The customization filter is spelled out directory by directory on purpose: the obvious
# `materials/models/weapons/customization/` also matches `paints/`, which is ~3 GB of
# pattern art already being extracted by the vmats pass.
set -e
VPK="/Users/matt/Library/Application Support/Steam/steamapps/common/Counter-Strike Global Offensive/game/csgo/pak01_dir.vpk"
CLI="${VRF:-$HERE/../../../../vrf/Source2Viewer-CLI}"
HERE="${0:A:h}"
OUT=$HERE/game
HERE="${HERE:A}"
T=${1:-3}

run() { echo "=== $1" | cut -c1-100; "$CLI" -i "$VPK" -o "$OUT" -d -f "$1" --threads $T \
        --gltf_export_format gltf --gltf_export_materials --gltf_export_extras >/dev/null; }

run "$(cat $HERE/cust_filter.txt)"
run "agents/models/shared/arms/"
run "weapons/models/"
echo DONE
