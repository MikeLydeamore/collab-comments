#!/bin/bash
# Usage: encode.sh <frames-dir> <output-basename> <gif-width>
set -euo pipefail
in="$1"; out="$2"; gw="${3:-1200}"
mkdir -p "$(dirname "$out")"
ffmpeg -y -loglevel error -framerate 25 -i "$in/f%05d.jpg" \
  -vf "scale=1920:-2:flags=lanczos,format=yuv420p" -c:v libx264 -preset slow -crf 20 -movflags +faststart "$out.mp4"
ffmpeg -y -loglevel error -framerate 25 -i "$in/f%05d.jpg" \
  -vf "fps=12,scale=${gw}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=192:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" \
  "$out.gif"
ls -lh "$out.mp4" "$out.gif"
