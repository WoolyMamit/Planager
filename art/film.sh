#!/bin/bash
# Turns the frames of realistic.py into the film the page plays.
#
#   film.sh <dawn|day|dusk|night> <frames folder>     needs ffmpeg
#
# realistic.py renders 300 frames, 30 a second, that loop. Every one of them is real:
# interpolating between fewer looked choppy where waves break.
set -e
sky=$1; from=$(cd "$2" && pwd); out=$(cd "$(dirname "$0")/../public/art/satellite" && pwd); work=$(mktemp -d)
case $sky in
  dawn) grade="eq=contrast=1.06:saturation=1.28" ;;
  day) grade="eq=contrast=1.12:saturation=1.30:brightness=-0.03" ;;
  dusk) grade="eq=contrast=1.05:saturation=1.12" ;;
  night) grade="eq=contrast=1.04:saturation=1.05" ;;
esac
[ "$(ls "$from" | grep -cE '^[0-9]{3}\.png$')" = 300 ] || { echo "need all 300 frames in $from" >&2; exit 1; }
ffmpeg -v error -y -framerate 30 -i "$from/%03d.png" -vf "$grade,format=yuv420p" \
  -c:v libvpx-vp9 -b:v 0 -crf 31 -g 60 -row-mt 1 -deadline good -cpu-used 1 -an "$out/$sky.webm"
ffmpeg -v error -y -i "$from/000.png" -vf "$grade" -frames:v 1 "$work/still.png"
echo "$work/still.png $out/$sky"
