#!/bin/bash
# Turns the frames of realistic.py into the film the page plays.
#
#   film.sh <dawn|day|dusk|night> <frames folder>     needs ffmpeg
#
# realistic.py renders 200 frames, 20 a second, that loop. Every second one is
# enough: the rest are interpolated, 40 dB from the real thing. The run starts
# half a second early and ends late, so the seam is interpolated like any other
# place, then exactly one loop is cut out of the middle.
set -e
sky=$1; from=$(cd "$2" && pwd); out=$(cd "$(dirname "$0")/../public/art/satellite" && pwd); work=$(mktemp -d)
case $sky in
  dawn) grade="eq=contrast=1.06:saturation=1.28" ;;
  day) grade="eq=contrast=1.12:saturation=1.30:brightness=-0.03" ;;
  dusk) grade="eq=contrast=1.05:saturation=1.12" ;;
  night) grade="eq=contrast=1.04:saturation=1.05" ;;
esac
n=0
for f in $(seq 190 2 198) $(seq 0 2 198) $(seq 0 2 8); do ln -s "$from/$(printf %03d "$f").png" "$work/$(printf %03d $n).png"; n=$((n + 1)); done
ffmpeg -v error -y -framerate 10 -i "$work/%03d.png" \
  -vf "minterpolate=fps=20:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:scd=none,trim=start_frame=10:end_frame=210,setpts=PTS-STARTPTS,$grade,format=yuv420p" \
  -c:v libvpx-vp9 -b:v 0 -crf 31 -g 40 -row-mt 1 -deadline good -cpu-used 1 -an "$out/$sky.webm"
ffmpeg -v error -y -i "$from/000.png" -vf "$grade" -frames:v 1 "$work/still.png"
echo "$work/still.png $out/$sky"
