#!/bin/sh
# Derive short, non-personal test clips from the existing synthetic tutorial.
set -eu
cd "$(dirname "$0")/../assets"
ffmpeg -nostdin -loglevel error -y -i benchmark-120.mp4 -an \
  -vf "trim=start_frame=15:end_frame=75,setpts=4*(PTS-STARTPTS),scale=3840:2160" -r 30 -frames:v 60 \
  -c:v libx264 -crf 17 -g 30 -pix_fmt yuv420p -movflags +faststart benchmark-4k.mp4
ffmpeg -nostdin -loglevel error -y -i ball-toss-tutorial.mp4 -an -frames:v 24 \
  -c:v libx265 -tag:v hvc1 -crf 21 -x265-params log-level=error -movflags +faststart benchmark-hevc.mp4
