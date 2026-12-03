"""Speak the video's voice lines with the local Kokoro model (no network, nothing leaves the machine).
Run with the Python of the venv that has kokoro-onnx:  python tts_kokoro.py <models-dir> <jobs.json>

Takes (what build_audio.py uses). A take is spoken in one go, so the sentence keeps its melody, then cut at
the '|' marks into phrases that the build places one by one: that is how pauses are designed.
    {"voice": "af_heart", "takes": [{"text": "Step two: | one click.", "speed": 0.96, "base": "/abs/vo/t-1a2b3c4d"}]}
writes <base>-0.wav, <base>-1.wav ... and <base>.json (phrase lengths, the pause Kokoro left at each cut, and
"soft": true where no real pause was found and the cut is a guess: listen to that one).

Single lines (older form): {"voice": "af_heart", "speed": 1.0, "jobs": [{"text": "...", "out": "/abs/line.wav"}]}

Install (about 1 GB, once), in a folder of your choice that KOKORO_HOME then points to:
    python3 -m venv $KOKORO_HOME/ttsvenv && $KOKORO_HOME/ttsvenv/bin/pip install kokoro-onnx soundfile
    mkdir $KOKORO_HOME/kokoro-models && cd $KOKORO_HOME/kokoro-models
    curl -LO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx
    curl -LO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin"""
import json, sys, os
import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

models, jobs_path = sys.argv[1], sys.argv[2]
cfg = json.load(open(jobs_path))
k = Kokoro(os.path.join(models, 'kokoro-v1.0.onnx'), os.path.join(models, 'voices-v1.0.bin'))
HOP = 0.005


def level_db(x, sr):
    """Loudness every 5 ms, in dB under the loudest moment."""
    n, w = int(sr * HOP), int(sr * 0.012)
    e = np.array([np.sqrt(np.mean(x[i:i + w] ** 2)) for i in range(0, max(1, len(x) - w), n)])
    return 20 * np.log10(e / (e.max() + 1e-12) + 1e-9)


def trim(x, sr, db, pre=0.012, post=0.05):
    on = np.flatnonzero(db > -42)
    a, b = max(0, int((on[0] * HOP - pre) * sr)), min(len(x), int((on[-1] * HOP + 0.012 + post) * sr))
    y = x[a:b].copy(); f = int(sr * 0.004); g = int(sr * 0.03)
    y[:f] *= np.linspace(0, 1, f); y[-g:] *= np.linspace(1, 0, g)
    return y


def weight(phrase):
    """How long a phrase should take, roughly: its phonemes plus a little for each pause mark."""
    ph = k.tokenizer.phonemize(phrase, 'en-us')
    return len(ph.replace(' ', '')) + 3 * sum(phrase.count(c) for c in ',;:') + 5 * sum(phrase.count(c) for c in '.?!')


def split(x, sr, phrases):
    db = level_db(x, sr)
    on = np.flatnonzero(db > -42); first, last = on[0], on[-1]
    quiet = db < -36; pauses = []; i = first
    while i < last:                                   # every quiet stretch inside the take
        if quiet[i]:
            j = i
            while j < last and quiet[j]: j += 1
            if (j - i) * HOP >= 0.035: pauses.append((i * HOP, j * HOP))
            i = j
        else:
            i += 1
    w = np.cumsum([weight(p) for p in phrases]); t0, t1 = first * HOP, last * HOP
    cuts, info, prev = [], [], t0
    for b in range(len(phrases) - 1):
        est = t0 + (t1 - t0) * w[b] / w[-1]
        cand = [(p[1] - p[0] - 0.3 * abs((p[0] + p[1]) / 2 - est), p) for p in pauses if p[0] > prev + 0.12 and abs((p[0] + p[1]) / 2 - est) < 0.8]
        if cand:
            _, p = max(cand); cuts.append((p[0] + p[1]) / 2); info.append({'pause': round(p[1] - p[0], 3), 'soft': False}); prev = p[1]
        else:                                         # no pause there: cut at the quietest instant near the guess
            a, c = int(max(prev + 0.1, est - 0.25) / HOP), int(min(t1 - 0.1, est + 0.25) / HOP)
            m = (a + int(np.argmin(db[a:c]))) * HOP if c > a else est
            cuts.append(m); info.append({'pause': 0.0, 'soft': True}); prev = m
    edges = [0.0] + cuts + [len(x) / sr]
    parts = [x[int(edges[i] * sr):int(edges[i + 1] * sr)] for i in range(len(phrases))]
    return [trim(p, sr, level_db(p, sr)) for p in parts], info


for t in cfg.get('takes', []):
    phrases = [p.strip() for p in t['text'].split('|')]
    x, sr = k.create(' '.join(phrases), voice=t.get('voice', cfg['voice']), speed=t.get('speed', 1.0), lang='en-us')
    if len(phrases) == 1:
        parts, info = [trim(x, sr, level_db(x, sr))], []
    else:
        parts, info = split(x, sr, phrases)
    for i, p in enumerate(parts):
        sf.write(f"{t['base']}-{i}.wav", p, sr, subtype='PCM_16')
    rep = {'text': t['text'], 'speed': t.get('speed', 1.0), 'phrases': [{'text': ph, 'dur': round(len(p) / sr, 3)} for ph, p in zip(phrases, parts)], 'cuts': info}
    json.dump(rep, open(t['base'] + '.json', 'w'), indent=1)
    print(' | '.join(f"{ph} [{len(p) / sr:.2f}]" for ph, p in zip(phrases, parts)) + ''.join('  SOFT CUT' for c in info if c['soft']))

for j in cfg.get('jobs', []):
    samples, sr = k.create(j['text'], voice=j.get('voice', cfg['voice']), speed=j.get('speed', cfg.get('speed', 1.0)), lang='en-us')
    sf.write(j['out'], samples, sr, subtype='PCM_16')
    print(f"{len(samples) / sr:6.2f} s  {os.path.basename(j['out'])}  {j['text']}")
