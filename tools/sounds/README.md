# How the sounds are made

`site/snd/*.mp3` come out of here; nothing in this folder is needed to run or deploy the site.

```
cd tools/sounds
npm ci --prefix ../..                                   # uisfx, the wood and stone clicks
mkdir -p npm raw && npm i --no-save --prefix npm sfx-brain-kit@1.0.1 @librescore/sf3@0.8.0 spessasynth_core@4
ln -s node_modules/sfx-brain-kit npm/sfx-brain-kit && ln -s node_modules/@librescore/sf3 npm/sf3
pip install numpy scipy                                 # and ffmpeg
python3 build.py                                        # writes site/snd/*.mp3 and sounds.js
```

- `design.py`: every sound, one line each. The page is in C major, Code Name in C minor (a club after midnight: vibraphone,
  double bass, brushes), so sounds that overlap never clash. Clicks and the build are wood and stone, teacup's pick.
- `lib.py`: clips, phrases played on a soundfont, simple tones, rooms, and levels by what a phone's small speaker can play.
- `render.mjs`: plays the phrases (spessasynth). `an.py`: measures a sound.
- `keep-legend.flac`, `keep-foil.flac`: the legendary medal's sounds. They stay exactly as they are.
- Each file starts with one short click that is never heard: the page uses it to find out how the browser cut the beginning.
