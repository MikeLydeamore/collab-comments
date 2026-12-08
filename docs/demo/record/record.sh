#!/bin/bash
# Re-record the demo clips in docs/demo.
# Usage: docs/demo/record/record.sh [1] [2] [3]   (default: all three)
# Needs: VS Code in /Applications, Quarto 1.4+, ffmpeg, python3, and Playwright
# (local or `npm install -g playwright` plus `npx playwright install chromium`).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
out="$here/.."
work="${DEMO_WORK:-${TMPDIR:-/tmp}/collab-comments-demo}"
work="${work%/}"
export DEMO_WORK="$work"
clips="${*:-1 2 3}"

(cd "$repo" && npm run compile >/dev/null)

for clip in $clips; do
  case "$clip" in
    1)
      node "$here/seed.js" base
      node "$here/clip1_vscode.js"
      "$here/encode.sh" "$work/frames/clip1" "$out/01-vscode-comments" 1100
      ;;
    2)
      node "$here/seed.js" base
      node "$here/clip2_preview.js" || { pkill -f "quarto.*preview report.qmd" || true; exit 1; }
      filter="[0]pad=iw+6:ih:0:0:color=0x2b2f36[a];[a][1]hstack=shortest=1"
      ffmpeg -y -loglevel error -framerate 25 -i "$work/frames/clip2_browser/f%05d.jpg" -framerate 25 -i "$work/frames/clip2_code/f%05d.jpg" \
        -filter_complex "$filter,scale=1920:-2:flags=lanczos,format=yuv420p" -c:v libx264 -preset slow -crf 20 -movflags +faststart "$out/02-live-preview.mp4"
      ffmpeg -y -loglevel error -framerate 25 -i "$work/frames/clip2_browser/f%05d.jpg" -framerate 25 -i "$work/frames/clip2_code/f%05d.jpg" \
        -filter_complex "$filter,fps=12,scale=1400:-1:flags=lanczos,split[x][y];[x]palettegen=max_colors=192:stats_mode=diff[p];[y][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" "$out/02-live-preview.gif"
      ;;
    3)
      node "$here/seed.js" base
      node "$here/clip3_word.js"
      "$here/encode.sh" "$work/frames/clip3" "$out/03-word-import" 1100
      ;;
    *) echo "Unknown clip: $clip" >&2; exit 2 ;;
  esac
done
ls -lh "$out"/*.gif "$out"/*.mp4
