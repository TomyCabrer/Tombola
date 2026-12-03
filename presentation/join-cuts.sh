#!/bin/zsh
# joins the clips into the full cuts without re-encoding: one per overview ending (A rug pull = default name, B page rolls into the sphere = "-ending-B")
# DOS opener only since 2026-12-03 17:00 (the team prefers it); the dust-opener clips are in clips/old/dust-opener (OPENERS="dos dust" brings them back once moved back).
# CLIPS=.../clips/stars joins the Stars-background set the same way.
# 02 starts on its opener's last frame, so each opener has its own 02. 02 ends on 03's first frame and 03 on 04's: re-export 02, 03, 04 together.
# 05 is the agent clip (st-agent): brain click on the end card of 04, then monitoring + Time Machine. The radar clip is in clips/old.
# 08 is the end (st-end): it starts on 05's last frame, then wordmark, three pillars, RUN TOMBOLA, power off. 06 and 07 are not in the cut.
C=${CLIPS:-${0:A:h}/clips}
T=${TMPDIR:-/tmp}
for op in ${=OPENERS:-dos}; do for en in A B; do
  f=$T/pvl-list-$op-$en.txt; sfx=$([ $en = B ] && echo -ending-B)
  print -l "file '$C/01$([ $op = dos ] && echo b || echo a)-opener-$op.mp4'" "file '$C/02-overview-after-$op-opener$sfx.mp4'" "file '$C/03-pillar1-evaluate-keenable.mp4'" "file '$C/04-pillar2-build-creem-lovable.mp4'" "file '$C/05-pillar3-agent-watch-time-machine.mp4'" "file '$C/08-the-end.mp4'" > $f
  ffmpeg -loglevel error -y -f concat -safe 0 -i $f -c copy -movflags +faststart $C/tombola-full-$op-opener$sfx.mp4 || exit 1
done; done
for f in $C/tombola-full-*.mp4; do ffprobe -v error -show_entries format=duration -of csv=p=0 $f | tr '\n' ' '; ls -lh $f | awk '{print $5, $9}'; done
