#!/usr/bin/env python3
"""Sound for the Tombola demo video: music, sound effects and voice-over.

    python3 build_audio.py                 # both mixes, muxed onto the full cut (DOS opener, ending A)
    python3 build_audio.py --opener dust   # the cut that opens with the dust words
    python3 build_audio.py --ending B      # the cut whose overview ends with the wall curling into the sphere
    python3 build_audio.py --voice bm_george --vo-style clean

Writes
    out/music.wav  out/sfx.wav  out/vo.wav            stems, 48 kHz stereo
    out/mix-voice.wav  out/mix-no-voice.wav            the two mixes
    ../clips/with-sound/tombola-dos-voice.mp4          picture + music + effects + voice
    ../clips/with-sound/tombola-dos-no-voice.mp4       picture + music + effects
    (tombola-dust-... with --opener dust, ...-ending-B-... with --ending B; out/ holds the last build)

Music and effects are synthesised here with numpy (nothing sampled, nothing to license) in the
look of the video: square-wave arpeggios and terminal blips for the DOS lettering, a dark
D-minor synth bed for the black / blue / purple.

Timing. Every cue is in seconds from the start of its own clip, as exported in ../clips. If a clip
is exported again the script says so; move that clip's cues, the rest still fit.
The music runs at 96 BPM in three sections, each pinned to its own clip (see SECTIONS).

Voice. The lines are in VO below. They are spoken by a local Kokoro model (see tts_kokoro.py) and
cached in vo/, so Kokoro is only needed again when a line's text changes; --voice say uses the
macOS voice instead. To use a person's recording, save it as vo/<clip>-<nn>.rec.wav (for example
vo/03-02.rec.wav) and re-run.
"""
import argparse, hashlib, json, os, subprocess, sys
import numpy as np
import scipy.signal as sg
from scipy.io import wavfile
from scipy.ndimage import minimum_filter1d, uniform_filter1d

SR = 48000
HERE = os.path.dirname(os.path.abspath(__file__))
CLIPS = os.path.normpath(os.path.join(HERE, '..', 'clips'))
OUT, VO_DIR = os.path.join(HERE, 'out'), os.path.join(HERE, 'vo')
KOKORO_HOME = os.environ.get('KOKORO_HOME', '/private/tmp/claude-501/s/437243194170/scratchpad')

# id, file, and the length and size of the export the cues below were written against
# Opener: dos (boot screen, dialogs, error bar) or dust (words made of dust).
# Ending A: the six cards are pulled into the sphere. Ending B: the wall curls into a cylinder that becomes the sphere.
def _arg(flag, default):
    return sys.argv[sys.argv.index(flag) + 1] if flag in sys.argv else default


OPENER = _arg('--opener', 'dos').lower()
ENDING = _arg('--ending', 'A').upper()
_B = '-ending-B' if ENDING == 'B' else ''
CUT = [('01', '01b-opener-dos.mp4', 21.233, 6679603) if OPENER == 'dos' else ('01', '01a-opener-dust.mp4', 17.333, 8826025),
       ('02', f'02-overview-after-{OPENER}-opener{_B}.mp4', 26.367,
        {'dosA': 30213854, 'dosB': 28306571, 'dustA': 29180029, 'dustB': 27258480}[OPENER + ENDING]),
       ('03', '03-pillar1-evaluate-keenable.mp4', 17.033, 10545219),
       ('04', '04-pillar2-build-creem-lovable.mp4', 24.033, 10950480),
       ('05', '05-pillar3-agent-watch-time-machine.mp4', 25.533, 7109326),
       ('08', '08-the-end.mp4', 5.433, 2441453)]
FULL = f'tombola-full-{OPENER}-opener{_B}.mp4'
NAME_AT = 16.30 if OPENER == 'dos' else 13.50      # when the name TOMBOLA has formed, in clip 01

# ---------------------------------------------------------------- voice-over: clip, start, text
VO_OPENER = {
    'dust': [('01', 1.00, 'Every founder asks two questions.'),
             ('01', 5.05, 'Should I build it?'),
             ('01', 9.25, 'And what do I charge?'),
             ('01', 11.05, 'Most answer both with a guess.'),
             ('01', 14.00, 'Tombola answers with evidence.'),
             ('02', 0.85, 'Idea in. Verdict out.')],
    'dos': [('01', 4.05, 'Every founder asks two questions.'),
            ('01', 6.25, 'Should I build it?'),
            ('01', 9.60, 'And what do I charge?'),
            ('01', 12.45, 'Most answer both with a guess.'),      # over ABORT, RETRY, GUESS?
            ('01', 16.55, 'Tombola answers with evidence.'),
            ('01', 19.00, 'Idea in. Verdict out.')],
}
VO = VO_OPENER[OPENER] + [
    ('02', 2.95, 'Six steps, run by autonomous agents.'),
    ('02', 6.60, 'It interviews you about your idea.'),
    ('02', 9.10, 'Researches the live web with Keenable.'),
    ('02', 11.55, 'Runs six checks, in code.'),
    ('02', 13.95, 'Prices it from what rivals charge.'),
    ('02', 16.35, 'Builds the page and takes the payment.'),
    ('02', 18.75, 'Then keeps watching, after launch.'),

    ('03', 0.50, 'Step one: evaluate. Keenable searches the live web for rivals and prices.'),
    ('03', 5.55, 'Then six checks decide: in code, not the model.'),
    ('03', 9.85, 'Verdict: build.'),
    ('03', 11.60, 'Four of six passed, none failed, and every fact keeps its source.'),

    ('04', 0.30, 'Step two: one click.'),
    ('04', 3.00, 'Lovable builds the site, layer by layer.'),
    ('04', 8.45, 'Creem turns each price into a real product.'),
    ('04', 12.85, 'You approve, and it goes live.'),
    ('04', 14.95, 'Checkout, tax and invoices: handled.'),
    ('04', 18.30, 'Built. Priced. Live.'),
    ('04', 20.40, 'Next: the agent follows the market.'),

    ('05', 0.90, 'Step three: watch. Keenable reads rival prices; Creem knows yours.'),
    ('05', 6.80, 'Then time runs. The agent keeps watching.'),
    ('05', 9.90, 'News: fuel costs jump. It gets ready, and waits.'),
    ('05', 13.55, 'Rivals raise. Your price follows, live in Creem.'),
    ('05', 17.90, 'A rival undercuts: half a step down.'),
    ('05', 20.50, "Keenable's Time Machine replays any day."),
    ('05', 23.30, 'Autonomous. Inside your limits.'),

    ('08', 1.30, 'Tombola. Your idea: checked, built, watched.'),
]

# ---------------------------------------------------------------- small DSP kit
rng = np.random.default_rng(11)
N_ = lambda sec: max(1, int(round(sec * SR)))
mtof = lambda m: 440.0 * 2 ** ((m - 69) / 12)
db = lambda x: 10 ** (x / 20)
noise = lambda n: rng.standard_normal(n)
expenv = lambda n, tau: np.exp(-np.arange(n) / (tau * SR))


def saw(f, n, ph0=0.0):
    """Band-limited (polyBLEP) sawtooth; f in Hz, a number or one value per sample."""
    dt = np.broadcast_to(np.asarray(f, float), (n,)) / SR
    ph = (ph0 + np.cumsum(dt)) % 1.0
    y = 2 * ph - 1
    m = ph < dt; x = ph[m] / dt[m]; y[m] -= x + x - x * x - 1
    m = ph > 1 - dt; x = (ph[m] - 1) / dt[m]; y[m] -= x * x + x + x + 1
    return y


pulse = lambda f, n, duty=0.5, ph0=0.0: 0.5 * (saw(f, n, ph0) - saw(f, n, ph0 + duty))
sine = lambda f, n, ph0=0.0: np.sin(2 * np.pi * np.cumsum(np.broadcast_to(np.asarray(f, float), (n,))) / SR + ph0)


def tri(f, n):
    ph = (np.cumsum(np.broadcast_to(np.asarray(f, float), (n,))) / SR) % 1.0
    return 4 * np.abs(ph - 0.5) - 1


def ar(n, a=0.005, r=0.05):
    e = np.ones(n); na, nr = min(n, N_(a)), min(n, N_(r))
    e[:na] *= np.linspace(0, 1, na); e[-nr:] *= np.linspace(1, 0, nr)
    return e


def glide(f0, f1, n, curve=1.0):
    return f0 * (f1 / f0) ** (np.linspace(0, 1, n) ** curve)


def _butter(kind, f, order=2, bw=1.6):
    f = float(np.clip(f, 25, SR * 0.45))
    if kind == 'band':
        return sg.butter(order, [f / bw, min(f * bw, SR * 0.49)], 'band', fs=SR, output='sos')
    return sg.butter(order, f, kind, fs=SR, output='sos')


lp = lambda x, f, order=2: sg.sosfilt(_butter('low', f, order), x, axis=0)
hp = lambda x, f, order=2: sg.sosfilt(_butter('high', f, order), x, axis=0)
bp = lambda x, lo, hi, order=2: sg.sosfilt(sg.butter(order, [lo, hi], 'band', fs=SR, output='sos'), x, axis=0)

_sos_cache = {}


def sweep(x, fc, kind='low', bw=1.6, order=2, block=384):
    """Filter with a moving cutoff: fc is one value per sample."""
    if x.ndim == 2:
        return np.stack([sweep(x[:, c], fc, kind, bw, order, block) for c in range(x.shape[1])], 1)
    n = len(x); fc = np.broadcast_to(np.asarray(fc, float), (n,)); y = np.empty(n); zi = None
    for b in range(0, n, block):
        key = (kind, int(round(np.log(max(fc[min(b + block // 2, n - 1)], 25.0)) * 60)), order, bw)
        sos = _sos_cache.get(key)
        if sos is None:
            sos = _sos_cache[key] = _butter(kind, np.exp(key[1] / 60), order, bw)
        if zi is None:
            zi = np.zeros((sos.shape[0], 2))
        y[b:b + block], zi = sg.sosfilt(sos, x[b:b + block], zi=zi)
    return y


def stereo(x, pan=0.0):
    """Mono to stereo; pan -1..1 as a number or one value per sample. Centre keeps the level."""
    if x.ndim == 2:
        return x
    a = (np.clip(pan, -1, 1) + 1) * np.pi / 4
    return np.stack([x * np.cos(a), x * np.sin(a)], 1) * 1.4142


def put(buf, t, x, gain_db=0.0, pan=0.0):
    x = stereo(x, pan) * db(gain_db)
    i = int(round(t * SR))
    if i < 0:
        x, i = x[-i:], 0
    j = min(len(buf), i + len(x))
    if j > i:
        buf[i:j] += x[:j - i]


def make_ir(dur=2.4, tau=0.42, seed=3, lo=220, hi=6500, pre=0.012):
    r = np.random.default_rng(seed); n = N_(dur)
    ir = r.standard_normal((n, 2)) * np.exp(-np.arange(n) / (tau * SR))[:, None]
    ir = bp(ir, lo, hi); ir[:N_(pre)] = 0
    return ir / np.sqrt((ir ** 2).sum(0).mean())


def reverb(x, ir):
    return np.stack([sg.fftconvolve(x[:, c], ir[:, c])[:len(x)] for c in range(2)], 1)


def auto(points, n, log=True):
    """Automation curve from (time, value) points, one value per sample."""
    t = np.arange(n) / SR; tt, vv = zip(*points)
    return np.exp(np.interp(t, tt, np.log(vv))) if log else np.interp(t, tt, vv)


def limit(x, ceil_db=-1.0, look=0.004):
    g = np.minimum(1.0, db(ceil_db) / np.maximum(np.abs(x).max(1), 1e-9))
    g = uniform_filter1d(minimum_filter1d(g, size=2 * N_(look) + 1), size=N_(look))
    return x * g[:, None]


def write_wav(path, x):
    wavfile.write(path, SR, np.round(np.clip(x, -1, 1) * 32767).astype(np.int16))


def loudness(path):
    """Integrated loudness (LUFS) and true peak (dBFS) as ffmpeg's EBU R128 meter reads them."""
    r = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', path, '-af', 'ebur128=peak=true', '-f', 'null', '-'],
                       capture_output=True, text=True).stderr
    tail = r[r.rfind('Summary:'):]
    i = float(tail.split('I:')[1].split('LUFS')[0])
    pk = float(tail.split('Peak:')[1].split('dBFS')[0])
    return i, pk


def probe(path):
    return float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
                                capture_output=True, text=True).stdout.strip())


# ---------------------------------------------------------------- the cut
OFF, t_ = {}, 0.0
STALE = []
for cid, f, exp, size in CUT:
    d = probe(os.path.join(CLIPS, f))
    if abs(d - exp) > 0.06:
        STALE.append(f'clip {cid} is {d:.2f} s, its cues were written for {exp:.2f} s')
    elif os.path.getsize(os.path.join(CLIPS, f)) != size:
        STALE.append(f'clip {cid} was exported again since its cues were written (same length)')
    OFF[cid] = t_; t_ += d
TOTAL = t_
NT = N_(TOTAL)
NB = NT + N_(4.0)  # working length with room for tails
T = lambda clip, t: OFF[clip] + t

BPM = 96.0
BEAT = 60 / BPM
BAR = 4 * BEAT
# first bar of each section and the moment it is pinned to; bars in between follow at 96 BPM
SECTIONS = [(0, 7, T('02', 0.0)),       # opener + overview: bar 7 starts with clip 02
            (17, 24, T('04', 0.10)),    # pillars 1 and 2: bar 24 starts with clip 04
            (34, 34, T('05', 1.07))]    # pillar 3: bar 34 as the agent's desk is up


def tb(bar, beat=0.0):
    first, pin_bar, pin_t = [x for x in SECTIONS if x[0] <= bar][-1]
    return pin_t + (bar - pin_bar) * BAR + beat * BEAT


END16 = tb(16) + BAR                    # where the overview build-up lands

# ---------------------------------------------------------------- music
CH = {'Dm': dict(b=38, pad=[50, 57, 62, 65], arp=[62, 65, 69, 74, 77, 81]),
      'Bb': dict(b=34, pad=[50, 58, 62, 65], arp=[58, 62, 65, 70, 74, 77]),
      'F': dict(b=41, pad=[48, 57, 60, 65], arp=[60, 65, 69, 72, 77, 81]),
      'C': dict(b=36, pad=[48, 55, 60, 64], arp=[60, 64, 67, 72, 76, 79]),
      'Gm': dict(b=31, pad=[50, 55, 58, 62], arp=[55, 58, 62, 67, 70, 74]),
      'A': dict(b=33, pad=[49, 57, 61, 64], arp=[57, 61, 64, 69, 73, 76])}
PROG = (['Dm'] * 7                                                   # 0-6   opener
        + ['Dm', 'Dm', 'Dm', 'Bb', 'F', 'C', 'Dm', 'Bb', 'Gm', 'A']  # 7-16  overview
        + ['Dm', 'Bb', 'Gm', 'A', 'Bb', 'F', 'C']                    # 17-23 pillar 1
        + ['Dm', 'F', 'C', 'Dm', 'Bb', 'F', 'C', 'Dm', 'Dm', 'Bb']   # 24-33 pillar 2, then the agent takes over
        + ['Dm', 'Dm', 'Bb', 'C', 'Dm', 'Bb', 'F', 'C', 'Gm', 'Bb', 'Dm']) # 34-44 pillar 3, end card (43), wordmark (44)
B_TM, B_CARD, B_END = 42, 43, 44     # Time Machine bar, end-card hit, wordmark hit
DRUMS = {**{b: 'heart' for b in range(0, 7)}, 7: 'four', 8: 'four', **{b: 'full' for b in range(9, 15)},
         15: 'build', 16: 'roll', 17: 'none', 18: 'half', 19: 'ticks', 20: 'none',
         21: 'full', 22: 'full', 23: 'full', 24: 'ticks', 25: 'four', 26: 'four',
         27: 'full', 28: 'full', 29: 'full', 30: 'full', 31: 'stab',
         32: 'ticks', 33: 'heart', 34: 'soft', 35: 'softsn',
         36: 'full', 37: 'full', 38: 'full', 39: 'full', 40: 'full', 41: 'full', 42: 'none', 43: 'end', 44: 'end'}
ARP_UP = [0, 2, 4, 2, 3, 2, 4, 5, 0, 2, 4, 2, 3, 4, 5, 4]
ARP_DOWN = [5, 4, 3, 2, 4, 3, 2, 1, 3, 2, 1, 0, 2, 1, 0, 1]
LEAD_A = [(0, 1.5, 74), (1.5, .5, 77), (2, 1.5, 81), (3.5, .5, 77)]
LEAD_B = [(0, 1.5, 72), (1.5, .5, 77), (2, 2, 81)]
LEAD_C = [(0, 1.5, 79), (1.5, .5, 76), (2, 1, 72), (3, 1, 74)]
LEAD = {21: LEAD_A, 22: LEAD_B, 23: LEAD_C, 28: LEAD_A, 29: LEAD_B, 30: LEAD_C, 36: LEAD_A,
        37: [(0, 1.5, 76), (1.5, .5, 79), (2, 2, 84)], 38: [(0, 1.5, 81), (1.5, .5, 77), (2, 2, 74)],
        39: LEAD_A, 40: LEAD_B, 41: [(0, 1, 76), (1, 1, 79), (2, 1, 84), (3, 1, 88)]}


def pad_note(m, dur, att=0.25, rel=0.6):
    n = N_(dur + rel); f = mtof(m)
    L = saw(f * 2 ** (-7 / 1200), n, rng.random()) + saw(f * 2 ** (4 / 1200), n, rng.random())
    R = saw(f * 2 ** (7 / 1200), n, rng.random()) + saw(f * 2 ** (-3 / 1200), n, rng.random())
    e = np.ones(n); na, nr = N_(att), N_(rel)
    e[:na] = np.linspace(0, 1, na) ** 1.5; e[-nr:] *= np.linspace(1, 0, nr)
    return np.stack([L * e, R * e], 1) * 0.25


def bass_note(m, dur, vel=1.0, bright=1400):
    n = N_(dur); f = mtof(m); s = saw(f, n)
    dark, br = lp(s, 320), lp(s, bright)
    return (dark + (br - dark) * expenv(n, 0.07) + 0.4 * sine(f, n) + 0.45 * sine(f * 2, n)) * ar(n, 0.004, 0.03) * vel * 0.5


def arp_note(m, vel=1.0, dur=0.24):
    n = N_(dur)
    return pulse(mtof(m), n, 0.25) * expenv(n, 0.07) * ar(n, 0.002, 0.02) * vel * 0.35


def lead_note(m, dur):
    n = N_(dur + 0.12); t = np.arange(n) / SR
    f = mtof(m) * (1 + 0.004 * np.sin(2 * np.pi * 5.5 * t) * np.clip((t - 0.15) / 0.2, 0, 1))
    y = lp(0.6 * tri(f, n) + 0.4 * pulse(f, n, 0.5), 3500)
    return y * ar(n, 0.012, 0.12) * 0.3


def kick(vel=1.0, soft=False):
    n = N_(0.42); t = np.arange(n) / SR
    y = np.sin(2 * np.pi * np.cumsum(54 + (60 if soft else 130) * np.exp(-t / 0.03)) / SR) * np.exp(-t / (0.2 if soft else 0.13))
    c = lp(noise(n) * np.exp(-t / 0.004), 4000) * (0.08 if soft else 0.35)
    return np.tanh(1.6 * (y + c)) * vel * 0.9


def snare(vel=1.0):
    n = N_(0.26); t = np.arange(n) / SR
    return (0.8 * bp(noise(n), 1200, 8000) * np.exp(-t / 0.07) + 0.5 * np.sin(2 * np.pi * 185 * t) * np.exp(-t / 0.045)) * vel * 0.5


def hat(vel=1.0, open_=False):
    n = N_(0.2 if open_ else 0.05); t = np.arange(n) / SR
    return hp(noise(n), 7500) * np.exp(-t / (0.06 if open_ else 0.014)) * vel * 0.22


def pingpong(x, time, fb=0.42, taps=5, wet=0.5):
    out = np.zeros_like(x); d = N_(time); src = x.mean(1)
    for k in range(1, taps + 1):
        tap = lp(src, 3800 / (1 + 0.25 * (k - 1))) * wet * fb ** (k - 1)
        if k * d >= len(x):
            break
        out[k * d:, k % 2] += tap[:len(x) - k * d] * 0.9
        out[k * d:, (k + 1) % 2] += tap[:len(x) - k * d] * 0.25
    return out


def build_music():
    pad, arp, bass, drm, snr, lead = (np.zeros((NB, 2)) for _ in range(6))
    kicks = []
    TF = T('05', 23.2)                      # the end card and the wordmark: these chords land on the picture, not on the grid
    TE = T('08', 1.05)
    HIT = {B_CARD: TF, B_END: TE}
    NAME_T = T('01', NAME_AT)
    LONG = (17, 24, 32, 33, 42)             # bars where the bass holds one note
    for bar, name in enumerate(PROG):
        c, t0, d = CH[name], (HIT[bar] if bar in HIT else tb(bar)), DRUMS[bar]
        # pad
        if bar == 20:
            for m in c['pad']: put(pad, t0, pad_note(m, 0.5, 0.2, 0.4), -3)
        elif bar == 31:
            for m in c['pad'] + [74]: put(pad, tb(31, 1), pad_note(m, 1.2, 0.01, 1.4), 2)
        elif bar == B_CARD:                 # held, unresolved, until the wordmark
            for m in c['pad'] + [70, 72]: put(pad, TF, pad_note(m, TE - TF - 0.15, 0.01, 0.3), 2)
        elif bar == B_END:
            for m in c['pad'] + [69, 76]: put(pad, TE, pad_note(m, 2.0, 0.01, 1.5), 3)
        elif bar == B_TM:
            for m in c['pad']: put(pad, t0, pad_note(m, max(0.3, TF - t0 - 0.15), 0.25, 0.25))
        else:
            att = 1.2 if bar < 5 else 0.25
            for m in c['pad']: put(pad, t0, pad_note(m, BAR, att, 0.7), -4 if bar < 5 else 0)
            if bar in (5, 6, 17, 33):  # the name lands / the agent wakes: add the ninth on top
                put(pad, max(t0, NAME_T) if bar == 5 else t0, pad_note(76, BAR, 0.4, 1.0), -4)
        # bass
        b = c['b']
        if bar in HIT:
            put(bass, HIT[bar], bass_note(b, (TE - TF - 0.1) if bar == B_CARD else 2.6, 1.0, 900), 2)
        elif bar == B_TM:
            put(bass, t0, bass_note(b, max(0.3, TF - t0 - 0.1), 0.8, 700), -2)
        elif bar in LONG:
            put(bass, t0, bass_note(b, BAR * 0.96, 0.8, 700), -2)
        elif bar == 31:
            put(bass, t0, bass_note(b, BEAT * 0.9), 0); put(bass, tb(31, 1), bass_note(b, BEAT * 2.5, 1.0, 900), 1)
        elif 7 <= bar < B_TM and bar != 20:
            for s in range(8):
                vel = (1.0 if s % 2 == 0 else 0.8) * (0.6 if bar == 19 else 0.85 if bar in (18, 34, 35) else 1.0)
                put(bass, tb(bar, s / 2), bass_note(b + (12 if s == 7 else 0), BEAT * 0.46, vel, 600 if bar == 19 else 1400))
        # arp
        tones = c['arp']
        if bar in (5, 6) or (7 <= bar <= B_TM and bar not in (20, 25, 31)):
            pat = ARP_DOWN if bar == B_TM else ARP_UP
            for s in range(16):
                if bar == 5 and tb(5, s / 4) < NAME_T - 0.05: continue
                if bar == 17 and s < 4: continue
                if bar in (34, 35) and s % 4 in (1, 3) and s not in (7, 15): continue   # watch: sparser, like a pulse
                if bar == B_TM and tb(bar, s / 4) > TF - 0.12: continue
                vel = (1.0 if s % 4 == 0 else 0.7) * (0.6 if bar in (5, 6, 24, 32, 33) else 1.0)
                put(arp, tb(bar, s / 4), arp_note(tones[pat[s]], vel), pan=-0.35 if s % 2 else 0.35)
        if bar in HIT:                      # a quick upward run on each of the two closing chords
            for k, m in enumerate(tones + [tones[0] + 24]):
                put(arp, HIT[bar] + k * 0.045, arp_note(m, 1.0, 0.5), 1, pan=-0.6 + 0.2 * k)
        # lead
        for beat, dur, m in LEAD.get(bar, []):
            put(lead, tb(bar, beat), lead_note(m, dur * BEAT * 0.92))
        # drums
        def K(beat, vel=1.0, soft=False, at=None):
            tk = tb(bar, beat) if at is None else at
            put(drm, tk, kick(vel, soft), -7 if soft else 0)
            if not soft: kicks.append(tk)
        if d == 'heart':
            K(0, 0.9, True); K(0.6, 0.6, True)
        if d in ('four', 'full', 'build', 'soft', 'softsn'):
            for b4 in range(4): K(b4, 0.8 if d.startswith('soft') else 1.0)
        if d == 'half':
            K(0); K(2.5, 0.85); put(snr, tb(bar, 2), snare(0.9))
        if d == 'full':
            put(snr, tb(bar, 1), snare()); put(snr, tb(bar, 3), snare())
            for s in range(16):
                if s % 4 == 2: put(drm, tb(bar, s / 4), hat(1.0, True), pan=0.25)
                elif s % 2: put(drm, tb(bar, s / 4), hat(0.45), pan=-0.25)
        if d in ('four', 'soft', 'softsn', 'build'):
            for b4 in range(4): put(drm, tb(bar, b4 + 0.5), hat(0.8, d != 'soft'), pan=0.25)
        if d == 'softsn':
            put(snr, tb(bar, 3), snare(0.7))
        if d == 'build':
            for s in range(8): put(snr, tb(bar, s / 2), snare(0.35 + 0.05 * s))
        if d == 'roll':
            for s in range(16): put(snr, tb(bar, s / 4), snare(0.3 + 0.045 * s))
            for s in range(8): put(snr, tb(bar, 3 + s / 8), snare(0.75 + 0.03 * s))
        if d == 'ticks':
            for s in range(16): put(drm, tb(bar, s / 4), hat(0.7 if s % 4 == 0 else 0.35), pan=0.3 if s % 2 else -0.3)
        if d == 'stab':
            K(0); K(1, 1.0); put(snr, tb(bar, 1), snare(1.0))
        if d == 'end':
            K(0, at=HIT[bar])

    for first, _, _ in SECTIONS[1:]:         # a gap between sections: hold the coming chord across it
        gap = tb(first) - (tb(first - 1) + BAR)
        if gap > 0.15:
            c = CH[PROG[first]]; t0 = tb(first - 1) + BAR
            for m in c['pad'] + [76]: put(pad, t0, pad_note(m, gap, 0.02, 0.8), 1)
            put(bass, t0, bass_note(c["b"], gap + 0.3, 0.9, 800), 0)
            put(drm, t0, kick(1.0)); kicks.append(t0)
    n = NB
    pad_cut = auto([(tb(0), 350), (tb(5), 600), (tb(7), 1500), (tb(9), 2500), (tb(17), 4000), (tb(19), 1200),
                    (tb(21), 3000), (tb(24), 1500), (tb(25), 2500), (tb(32), 1500), (tb(34), 1800), (tb(36), 3000),
                    (tb(42), 3000), (tb(42, .4), 1100), (TF - 0.12, 1100), (TF, 4500), (TF + 9, 4500)], n)
    arp_cut = auto([(tb(5), 500), (tb(7), 1500), (tb(9), 3500), (tb(15), 5000), (tb(17), 2500), (tb(19), 2500), (tb(19, .8), 600),
                    (tb(20, 3.6), 400), (tb(21), 5000), (tb(24), 5000), (tb(24, .4), 900), (tb(26), 900), (tb(27), 4000),
                    (tb(31), 5000), (tb(32), 5000), (tb(32, .4), 800), (tb(34), 1200), (tb(36), 2200), (tb(36, .5), 5000),
                    (tb(42), 5000), (tb(42, .4), 900), (TF - 0.12, 900), (TF, 5000), (TF + 9, 5000)], n)
    pad = sweep(pad, pad_cut, block=256)
    arp = sweep(arp, arp_cut, block=256)
    arp = arp + pingpong(arp, BEAT * 0.75)
    # the kick pushes the rest down for a moment (side-chain pump)
    sc = np.ones(n); L = N_(0.3); curve = 1 - 0.55 * (1 - np.linspace(0, 1, L) ** 0.6)
    for kt in kicks:
        i = int(kt * SR)
        if 0 <= i < n - L: sc[i:i + L] = np.minimum(sc[i:i + L], curve)
    scv = sc[:, None]
    ir = make_ir(2.6, 0.5, 5)
    wet = reverb(pad * 0.22 + arp * 0.3 + lead * 0.45 + snr * 0.35, ir) * 0.5
    mus = (pad * scv * db(-6) + arp * (0.5 + 0.5 * scv) * db(-2) + bass * scv * db(-6) + drm * db(-5)
           + snr * db(-5) + lead * db(-5) + wet * db(-4))
    mus = hp(mus, 38) + hp(mus, 2500, 1) * 0.6        # no rumble, a little air
    # overview build-up: thin the low end out on the way into the flash
    a, b = int(tb(15) * SR), int(END16 * SR)
    mus[a:b] = sweep(mus[a:b], glide(30, 700, b - a, 1.6), 'high', block=512)
    # hold everything back while the ball climbs the tube
    pts = [(0, 1), (T('03', 7.55), 1), (T('03', 7.95), 0.03), (T('03', 9.25), 0.03), (T('03', 9.33), 1),
           (T('08', 4.76), 1), (T('08', 4.9), 0), (TOTAL + 5, 0)]      # and it all stops when the screen switches off
    if OPENER == 'dos':                     # the error bar: the bed drops away, then comes back as the blocks gather
        pts += [(T('01', 12.15), 1), (T('01', 12.27), 0.25), (T('01', 14.6), 0.25), (T('01', 16.0), 1)]
    g = auto(sorted(pts), n, log=False)
    mus *= g[:, None]
    return np.tanh(mus * 1.15) / 1.15


# ---------------------------------------------------------------- sound effects
def bell(m, dur=0.7, tau=0.16, amp=1.0):
    n = N_(dur); t = np.arange(n) / SR; f = mtof(m)
    y = (np.sin(2 * np.pi * f * t) + 0.5 * np.sin(2 * np.pi * f * 2.76 * t) * np.exp(-t / (tau * 0.4))
         + 0.3 * np.sin(2 * np.pi * f * 5.4 * t) * np.exp(-t / (tau * 0.2))) * np.exp(-t / tau)
    return y * ar(n, 0.002, 0.05) * 0.4 * amp


def seq(notes, gap=0.07, **kw):
    """A few bells in a row, as one sound."""
    n = N_(gap * (len(notes) - 1) + kw.get('dur', 0.7)); y = np.zeros(n)
    for k, m in enumerate(notes):
        b = bell(m, **kw); i = N_(gap * k) if k else 0; y[i:i + len(b)] += b[:n - i]
    return y


def pluck(m, dur=0.4, duty=0.25, tau=0.09, bright=4500):
    n = N_(dur)
    return lp(pulse(mtof(m), n, duty) * expenv(n, tau), bright) * ar(n, 0.001, 0.03) * 0.6


def tick(m=96):
    n = N_(0.03)
    return pulse(mtof(m), n, 0.5) * expenv(n, 0.006) * 0.5


def typing(dur, rate=17):
    n = N_(dur + 0.06); y = np.zeros(n)
    for k in range(int(dur * rate)):
        if rng.random() < 0.85:
            tk = tick(90 + int(rng.integers(0, 5))); i = int((k / rate + rng.uniform(0, 0.012)) * SR)
            y[i:i + len(tk)] += tk[:n - i] * rng.uniform(.5, 1)
    return y


def dust_form(dur=0.85):
    n = N_(dur); t = np.linspace(0, 1, n)
    e = t ** 2.2 * np.clip((1 - t) / 0.04, 0, 1)
    y = np.stack([sweep(noise(n), glide(700, 6500, n), 'band', 1.5), sweep(noise(n), glide(800, 7000, n), 'band', 1.5)], 1) * e[:, None] * 0.9
    g = np.zeros((n + N_(0.06), 2))
    for _ in range(int(150 * dur)):
        u = rng.random() ** 0.5; gl = N_(0.004 + 0.008 * rng.random()); f = 2500 + 6000 * rng.random() * (0.4 + 0.6 * u)
        put(g, u * dur * 0.97, np.sin(2 * np.pi * f * np.arange(gl) / SR) * np.hanning(gl) * (0.3 + 0.7 * u), -8, rng.uniform(-0.9, 0.9) * (1 - 0.6 * u))
    g[:n] += y
    return g


def dust_burn(dur=1.05):
    n = N_(dur); t = np.linspace(0, 1, n)
    x = sweep(noise(n), glide(6000, 500, n, 0.7), 'band', 1.7)
    cr = np.zeros(n); k = rng.random(n) < 0.004 * (1 - t) ** 2; cr[k] = rng.uniform(-1, 1, int(k.sum()))
    y = (x * 0.9 + bp(cr, 1800, 9000) * 4) * np.clip(t / 0.06, 0, 1) * (1 - t) ** 1.6
    return stereo(y, np.linspace(-0.1, 0.75, n)) * 0.9


def whoosh(dur=0.5, f0=400, f1=3000, p0=-0.6, p1=0.6, bw=1.8):
    n = N_(dur); t = np.linspace(0, 1, n)
    return stereo(sweep(noise(n), glide(f0, f1, n), 'band', bw) * np.sin(np.pi * t) ** 2, np.linspace(p0, p1, n))


def riser(dur, f0=180, f1=1400):
    n = N_(dur); t = np.linspace(0, 1, n)
    nz = sweep(noise(n), glide(500, 9000, n, 1.5), 'band', 2.2)
    tone = lp(saw(glide(f0, f1, n, 1.3), n) * 0.35 + sine(glide(f0 * 2, f1 * 2, n, 1.3), n) * 0.25, 5000)
    y = (nz * 0.8 + tone * (1 + 0.35 * np.sin(2 * np.pi * np.cumsum(glide(6, 22, n)) / SR))) * t ** 2.5
    return np.stack([y, np.roll(y, N_(0.004))], 1)


def impact(sub=1.0, bright=1.0, tail=1.2):
    n = N_(tail); t = np.arange(n) / SR
    s = np.sin(2 * np.pi * np.cumsum(38 + 90 * np.exp(-t / 0.07)) / SR) * np.exp(-t / 0.33)
    nz = lp(noise(n), 2600) * np.exp(-t / 0.11) + hp(noise(n), 4000) * np.exp(-t / 0.035) * 0.5
    return np.tanh(1.5 * (s * sub * 1.1 + nz * 0.55 * bright)) * 0.9


def flash(up=0.4, hold=0.38, down=0.9):
    n = N_(up + hold + down); t = np.arange(n) / SR
    e = np.where(t < up, (t / up) ** 2, np.where(t < up + hold, 1.0, np.exp(-(t - up - hold) / (down / 3))))
    sh = sum(np.sin(2 * np.pi * mtof(m) * t + rng.random() * 6) for m in (86, 93, 98, 102)) * 0.12
    return np.stack([hp(noise(n), 2500) * 0.5 + sh, hp(noise(n), 2500) * 0.5 + sh], 1) * e[:, None] * 0.7


def key_press():
    n = N_(0.9); t = np.arange(n) / SR
    th = np.sin(2 * np.pi * np.cumsum(70 + 110 * np.exp(-t / 0.02)) / SR) * np.exp(-t / 0.09)
    ck = lp(noise(n) * np.exp(-t / 0.006), 3500) * 0.8
    zap = lp(pulse(glide(260, 2600, n, 0.5), n, 0.3), 6000) * np.exp(-((t - 0.2) / 0.13) ** 2) * (t > 0.04) * 0.35
    return np.tanh(1.4 * (th + ck)) * 0.9 + zap


def mouse_click():
    n = N_(0.12); y = np.zeros(n); c = hp(noise(N_(0.006)), 2500) * np.hanning(N_(0.006)); i = N_(0.07)
    y[:len(c)] += c; y[i:i + len(c)] += c * 0.6
    return (y + sine(900, n) * expenv(n, 0.008) * 0.3) * 0.8


def zipup(m):
    n = N_(0.26); t = np.arange(n) / SR
    z = sine(glide(mtof(m) / 2, mtof(m), n, 0.6), n) * np.exp(-((t - 0.09) / 0.06) ** 2) * 0.5
    p = pluck(m, 0.3); i = N_(0.1); z[i:] += p[:n - i] * 0.8
    return z


def cash():
    n = N_(1.3); t = np.arange(n) / SR
    y = np.zeros(n); a, b = bell(81, 0.5, 0.14), bell(86, 1.2, 0.36); i = N_(0.09)
    y[:len(a)] += a * 1.1; y[i:i + len(b)] += b[:n - i] * 1.4
    return y + hp(noise(n), 3000) * np.exp(-t / 0.004) * 0.3


def ping(m=88):
    n = N_(1.4); t = np.arange(n) / SR
    y = np.sin(2 * np.pi * mtof(m) * t) * np.exp(-t / 0.16) * ar(n, 0.003, 0.1); out = y.copy(); d = N_(0.21)
    for k in (1, 2, 3): out[k * d:] += lp(y, 3000 / k)[:n - k * d] * 0.45 ** k
    return out * 0.5


def crt_on():
    n = N_(0.7); t = np.arange(n) / SR
    return (np.sin(2 * np.pi * 55 * t) * np.exp(-t / 0.12) * 0.9 + hp(noise(n), 3000) * np.exp(-t / 0.07) * 0.25
            + sine(glide(200, 9000, n, 0.4), n) * np.exp(-t / 0.1) * 0.06)


def power_down(dur=0.55, f0=600, f1=60):
    n = N_(dur)
    return lp(saw(glide(f0, f1, n, 0.7), n), 1800) * ar(n, 0.01, dur * 0.6) * 0.5


def bloop(f0=300, f1=950, dur=0.16):
    n = N_(dur)
    return sine(glide(f0, f1, n, 0.5), n) * expenv(n, dur / 3) * ar(n, 0.002, 0.03) * 0.7


def shock(dur=1.3):
    n = N_(dur); t = np.linspace(0, 1, n)
    y = sweep(noise(n), glide(3200, 180, n, 0.6), 'band', 2.0) * np.clip(t / 0.02, 0, 1) * (1 - t) ** 1.4
    return np.stack([y, np.roll(y, N_(0.011))], 1) * 1.2


def line_draw(dur, m0, m1):
    n = N_(dur); t = np.linspace(0, 1, n)
    y = sine(glide(mtof(m0), mtof(m1), n), n) * 0.5 + sweep(noise(n), glide(1500, 5000, n), 'band', 1.4) * 0.25
    return stereo(y * np.sin(np.pi * t) ** 1.2 * 0.5, np.linspace(-0.6, 0.6, n))


def rewind(music, t_end, dur=1.5, speed=4):
    """Tape rewind made from the music itself: the last few seconds, backwards and fast."""
    seg = music[N_(t_end - dur * speed):N_(t_end)][::-1]
    y = hp(sg.resample_poly(seg, 1, speed, axis=0), 500); n = len(y); t = np.arange(n) / SR
    whir = lp(saw(glide(1900, 520, n, 0.8), n), 3000) * 0.05
    return (y * 2.2 + whir[:, None]) * ((1 + 0.3 * np.sin(2 * np.pi * 19 * t)) * ar(n, 0.04, 0.12))[:, None]


def beep(f=1000, dur=0.12, duty=0.5):
    n = N_(dur)
    return pulse(f, n, duty) * ar(n, 0.002, 0.012) * 0.4


def glitch(dur=0.2):
    n = N_(dur); k = N_(0.012); m = n // k + 1
    y = pulse(np.repeat(rng.uniform(200, 4000, m), k)[:n], n, 0.3) * 0.5 + hp(noise(n), 2500) * 0.25
    return y * np.repeat((rng.random(m) < 0.7).astype(float), k)[:n] * ar(n, 0.002, 0.01) * 0.6


def floppy(dur):
    n = N_(dur); y = sine(90, n) * 0.08; L = N_(0.012)
    for k in range(int(dur * 28)):
        i = int(k / 28 * SR); c = lp(noise(L), 1200) * np.hanning(L)
        y[i:i + L] += c[:n - i] * rng.uniform(.5, 1)
    return y * ar(n, 0.03, 0.1) * 0.6


def keys(dur, count, m=84):
    """Typed characters: one clack per character."""
    n = N_(dur + 0.08); y = np.zeros(n); c0 = mouse_click()[:N_(0.03)]
    for k in range(count):
        i = int((k / count * dur + rng.uniform(0, 0.008)) * SR); c = c0 * rng.uniform(.6, 1) + np.pad(tick(m + int(rng.integers(0, 4))), (0, len(c0) - N_(0.03)))[:len(c0)] * 0.5
        y[i:i + len(c)] += c[:n - i]
    return y


def build_sfx(music):
    dry, send = np.zeros((NB, 2)), np.zeros((NB, 2))

    def S(clip, t, x, g=0.0, pan=0.0, rv=0.15):
        x = stereo(x, pan); put(dry, T(clip, t), x, g); put(send, T(clip, t), x, g + 20 * np.log10(max(rv, 1e-4)))

    if OPENER == 'dust':
        # 01 opener: words gather from dust, burn away, then the name
        S('01', 0.0, crt_on(), -8, rv=0.1)
        for t0, dur, burn, m in ((0.10, 0.85, 2.70, 86), (4.20, 0.80, 6.80, 88), (8.45, 0.85, 10.90, 89)):
            S('01', t0, dust_form(dur), -13, rv=0.3); S('01', t0 + dur, bell(m, 0.5, 0.11), -17, rv=0.5)
            S('01', burn, dust_burn(1.1), -13, rv=0.3)
        S('01', 12.55, dust_form(1.0), -10, rv=0.35)
    else:
        # 01 opener: a DOS machine boots, asks, cannot decide, errors out, then the name is built from blocks
        S('01', 0.0, crt_on(), -6, rv=0.1); S('01', 0.42, hp(noise(N_(0.3)), 2500) * expenv(N_(0.3), 0.06) * 0.5, -14, rv=0.1)
        S('01', 0.86, beep(1000, 0.13), -15, rv=0.1)                                   # power-on self test
        S('01', 0.95, floppy(1.0), -22, pan=-0.4, rv=0.05)
        for k, t0 in enumerate((0.92, 1.05, 1.28, 1.50)):                              # memory, Keenable, Creem, six checks: OK
            S('01', t0, tick(88), -22, pan=-0.6); S('01', t0 + 0.09, beep(1760 + 220 * k, 0.04), -24, pan=-0.3)
        S('01', 2.05, keys(0.55, 8), -20, pan=-0.6, rv=0.05); S('01', 2.68, pluck(45, 0.2, 0.5, 0.04), -17, pan=-0.6)
        S('01', 3.45, glitch(0.25), -18, rv=0.1)
        S('01', 3.87, keys(0.62, 15, 79), -15, rv=0.1); S('01', 4.56, bell(86, 0.5, 0.11), -17, rv=0.5)
        S('01', 5.50, glitch(0.4), -16, rv=0.15)
        S('01', 5.93, pluck(50, 0.35, 0.5, 0.07), -12, rv=0.25); S('01', 5.93, whoosh(0.25, 700, 2200, 0, 0), -19)
        for k, t0 in enumerate((6.47, 6.70, 6.97, 7.20, 7.47, 7.73, 7.97, 8.23, 8.47, 8.73)):   # yes, no, yes, no...
            S('01', t0, beep(mtof(76 if k % 2 == 0 else 81), 0.06), -17, pan=0.35 if k % 2 == 0 else -0.35, rv=0.15)
        S('01', 8.90, whoosh(0.25, 2200, 600, 0, 0), -18)
        S('01', 9.00, keys(0.95, 17, 79), -15, rv=0.1)
        nc = N_(2.1); spin = np.zeros(nc)                                              # the price that will not settle
        for k in range(int(2.1 * 22)):
            c = beep(mtof(72 + int(rng.integers(0, 14))), 0.03); i = int(k / 22 * SR); spin[i:i + len(c)] += c[:nc - i]
        S('01', 9.40, spin * ar(nc, 0.1, 0.15), -24, pan=0.1, rv=0.1)
        S('01', 11.50, bloop(700, 180, 0.35), -14, rv=0.3)
        S('01', 12.08, glitch(0.2), -15, rv=0.1)
        S('01', 12.27, beep(196, 0.32, 0.3), -11, rv=0.2); S('01', 12.27, impact(0.6, 0.6, 0.8), -12, rv=0.3)   # error bar
        S('01', 12.42, keys(0.75, 20, 76), -18, rv=0.1)
        S('01', 12.92, beep(330, 0.11, 0.3), -16); S('01', 13.05, beep(262, 0.18, 0.3), -16, rv=0.2)        # evidence not found
        S('01', 13.37, beep(880, 0.09), -13, rv=0.2); S('01', 13.68, beep(880, 0.14), -13, rv=0.2)
        S('01', 13.88, glitch(0.22), -13, rv=0.15); S('01', 13.95, power_down(0.6, 700, 50), -13, rv=0.3)
        S('01', 14.55, dust_form(1.7), -13, rv=0.35)                                    # blocks drift in and lock together
        for k in range(26):
            u = (k / 26) ** 0.6
            S('01', 15.45 + 0.8 * u, pluck(62 + int(rng.integers(0, 4)) * 5, 0.12, 0.5, 0.025), -24 + 6 * u, pan=rng.uniform(-0.7, 0.7), rv=0.2)
        S('01', 16.50, keys(1.45, 11), -20, rv=0.05); S('01', 18.05, pluck(45, 0.2, 0.5, 0.04), -16)
        S('01', 18.55, seq([81, 86], 0.08, dur=0.7, tau=0.2), -19, rv=0.5)
    S('01', NAME_AT, impact(0.9, 0.5, 1.5), -9, rv=0.5); S('01', NAME_AT + 0.02, seq([74, 81, 86, 93], 0.05, dur=1.4, tau=0.4), -15, rv=0.7)

    # 02 overview: page curves, six cards, slides into the slit, flash
    S('02', 0.15, whoosh(0.9, 250, 1200, 0, 0, 2.2), -17, rv=0.3)          # blue turns purple
    S('02', 1.40, whoosh(1.3, 180, 900, 0, 0, 2.2), -12, rv=0.3)
    for tg in (1.62, 1.84, 2.06, 2.26):  # the name glitches as the page bends
        S('02', tg, pulse(mtof(50), N_(0.07), 0.12) * ar(N_(0.07), 0.002, 0.01) * 0.4 + hp(noise(N_(0.07)), 3000) * 0.15, -16, rv=0.1)
    for k, (tw, m) in enumerate(((6.27, 74), (8.74, 77), (11.20, 81), (13.64, 84), (16.04, 86), (18.44, 89))):
        d = 1 if k % 2 == 0 else -1
        S('02', tw - 0.22, whoosh(0.5, 500, 2600, -0.7 * d, 0.7 * d), -15)
        S('02', tw + 0.30, pluck(m, 0.5, 0.25, 0.12), -13, rv=0.35); S('02', tw + 0.30, pluck(m - 12, 0.4, 0.5, 0.08), -17)
        for j in range(3 if k not in (0, 5) else 2):
            S('02', tw + 0.78 + 0.27 * j, tick(98 + j), -25, pan=-0.3 + 0.2 * j, rv=0.05)
    S('02', 20.90, whoosh(0.7, 2400, 350, 0, 0, 2.2), -13, rv=0.25)
    E16 = END16 - OFF['02']                 # the build-up lands here: the wall is gone, the sphere is left
    if ENDING == 'A':                       # the sphere appears and pulls the six cards in, one after another
        S('02', 21.95, bloop(200, 520, 0.3), -15, pan=0.6, rv=0.4)
        for k in range(6):
            S('02', 22.25 + 0.4 * k, whoosh(0.42, 500 + 120 * k, 3200 + 300 * k, -0.6 + 0.1 * k, 0.6, 1.7), -15, rv=0.25)
            S('02', 22.62 + 0.4 * k, pluck(74 + 2 * k, 0.2, 0.25, 0.04), -19, pan=0.6, rv=0.3)
    else:                                   # the wall curls shut into a cylinder, which becomes the sphere
        S('02', 22.30, whoosh(2.3, 260, 2600, -0.7, 0.7, 2.0), -12, rv=0.3)
        S('02', 24.50, bloop(240, 900, 0.3), -13, rv=0.4)
        S('02', 25.55, pluck(50, 0.35, 0.5, 0.07), -14, rv=0.3)
    S('02', E16 - 2.6, riser(2.6), -12, rv=0.3)
    S('02', E16, impact(1.0, 0.8, 1.7), -6, rv=0.6); S('02', E16 + 0.02, seq([62, 69, 74, 81], 0.04, dur=1.5, tau=0.45), -15, rv=0.7)
    if ENDING == 'A':
        S('02', E16 + 0.1, whoosh(1.2, 900, 350, 0.6, 0.0, 2.0), -17, rv=0.3)  # the sphere glides to the middle

    # 03 pillar 1: Keenable results fly into the sphere, six checks, the BUILD ball, the reasons
    S('03', 0.70, whoosh(0.9, 500, 1800, -0.9, -0.1), -17)
    S('03', 1.60, bloop(240, 700), -15, pan=-0.15, rv=0.3)
    for k, t0 in enumerate(np.arange(1.3, 4.6, 0.235)):
        m = [74, 77, 79, 81, 84, 86][int(rng.integers(0, 6))]
        S('03', t0 + rng.uniform(-0.03, 0.03), pluck(m, 0.25, 0.25, 0.05), -24, pan=rng.uniform(-0.8, 0.8), rv=0.3)
    for t0, dur in ((0.25, 0.4), (1.9, 1.3), (4.8, 0.5), (5.3, 0.7), (5.85, 0.7), (6.35, 0.7), (6.85, 0.7), (7.4, 0.45), (13.0, 1.3)):
        S('03', t0, typing(dur), -27, pan=-0.75, rv=0.03)
    S('03', 4.75, power_down(), -15, rv=0.3)
    for t0, m in ((5.75, 74), (6.05, 77), (6.30, 81), (6.75, 86)):
        S('03', t0, pluck(m, 0.35, 0.5, 0.07), -14, pan=0.5, rv=0.3)
    S('03', 7.80, seq([86, 93], 0.06, dur=0.5, tau=0.12), -17, pan=0.5, rv=0.4)   # none failed
    S('03', 7.65, riser(1.15, 220, 1900), -12, rv=0.3)
    S('03', 8.80, bloop(380, 1500, 0.2), -9, rv=0.3)
    S('03', 9.35, impact(1.15, 1.0, 1.9), -3, rv=0.7); S('03', 9.37, shock(), -8, rv=0.4)
    S('03', 9.36, seq([62, 69, 74, 81, 86], 0.03, dur=1.6, tau=0.5), -13, rv=0.7)
    for t0, notes, side in ((10.25, [74, 81], -1), (10.70, [76, 83], -1), (11.10, [77, 84], -1), (11.40, [79, 86], 1), (11.75, [72, 70], 1), (12.20, [74, 76], 1)):
        S('03', t0, seq(notes, 0.06, dur=0.45, tau=0.1), -17, pan=0.6 * side, rv=0.3)
    S('03', 14.35, seq([81, 86, 93], 0.07, dur=0.9, tau=0.25), -16, rv=0.5)
    S('03', 15.50, bloop(300, 620, 0.3), -15, rv=0.3)                         # the ball lifts off, the reasons clear
    S('03', 16.05, whoosh(0.6, 2200, 400, 0, 0, 2.0), -14, rv=0.3)

    # 04 pillar 2: one key, Lovable stacks the site, Creem products, publish, first payment
    S('04', 0.05, whoosh(0.75, 400, 2600, 0, 0, 1.9), -14, rv=0.3)
    S('04', 0.78, bloop(260, 900, 0.22), -13, rv=0.4); S('04', 0.82, shock(0.7), -18, rv=0.4)
    S('04', 1.87, key_press(), -4, rv=0.35); S('04', 1.95, shock(0.9), -15, rv=0.4)
    S('04', 2.77, pluck(62, 0.4, 0.5, 0.1), -15, rv=0.3)
    for k, t0 in enumerate((3.3, 3.8, 4.3, 4.8, 5.4, 6.0)):
        S('04', t0, zipup([62, 65, 69, 72, 74, 77][k]), -15, pan=0.5 - 0.15 * k, rv=0.3)
    S('04', 2.9, typing(1.2), -27, pan=-0.75, rv=0.03)
    S('04', 7.25, whoosh(0.45, 2600, 500, 0.3, 0), -16); S('04', 7.62, pluck(50, 0.3, 0.5, 0.05), -12)
    S('04', 7.90, seq([74, 81, 86], 0.06, dur=0.8, tau=0.2), -15, rv=0.5)
    S('04', 8.30, bloop(300, 800), -16, pan=-0.5, rv=0.3); S('04', 8.4, typing(1.0), -27, pan=-0.75, rv=0.03)
    for k, t0 in enumerate((9.3, 9.8, 10.3)):
        S('04', t0, bell([81, 84, 88][k], 0.5, 0.12), -15, pan=-0.3 + 0.3 * k, rv=0.4)
    S('04', 10.85, seq([86, 93], 0.06, dur=0.5, tau=0.12), -18, rv=0.4)
    S('04', 12.80, pluck(57, 0.3, 0.5, 0.06), -14, rv=0.2); S('04', 12.80, whoosh(0.25, 800, 2400, 0, 0), -19)
    S('04', 14.02, mouse_click(), -10); S('04', 14.06, whoosh(0.5, 400, 3200, -0.2, 0.3), -15, rv=0.3)
    S('04', 14.40, whoosh(0.55, 1800, 600, 0.1, 0.5), -16)
    S('04', 15.00, pluck(69, 0.3, 0.5, 0.06), -17, pan=0.4, rv=0.2)
    S('04', 16.32, mouse_click(), -10, pan=0.3); S('04', 16.40, cash(), -8, pan=0.25, rv=0.5)
    S('04', 18.17, impact(0.9, 0.8, 1.5), -6, rv=0.6)
    S('04', 19.72, bloop(220, 660, 0.3), -15, rv=0.4); S('04', 19.84, seq([74, 81, 88], 0.06, dur=0.8, tau=0.22), -17, rv=0.6)   # the project agent wakes
    S('04', 20.0, typing(1.2), -27, pan=-0.6, rv=0.03)
    S('04', 21.90, mouse_click(), -10); S('04', 21.95, bloop(300, 1200, 0.22), -13, rv=0.4); S('04', 21.97, shock(0.8), -17, rv=0.4)
    S('04', 22.30, whoosh(0.9, 2400, 300, 0, 0, 2.2), -15, rv=0.4)

    # 05 pillar 3: the agent's desk. Watch (Keenable + Creem), time runs (alerts, price moves), Time Machine
    S('05', 0.30, whoosh(0.6, 300, 2400, -0.4, 0.4), -15, rv=0.2)
    for k, t0 in enumerate((0.53, 0.77, 0.93)):
        S('05', t0, pluck([62, 69, 74][k], 0.3, 0.5, 0.06), -17, pan=-0.5 + 0.4 * k, rv=0.2)
    n3 = N_(2.7); tk = np.zeros(n3)
    for k in range(int(2.7 * 15)):   # the pages-read counter racing
        c = tick(96 + (k % 5)); i = int(k / 15 * SR); tk[i:i + len(c)] += c[:n3 - i] * rng.uniform(0.5, 1)
    S('05', 1.0, tk * ar(n3, 0.2, 0.7), -29, pan=-0.6, rv=0.03)
    for k, t0 in enumerate((1.5, 1.95, 2.35, 2.75, 3.15)):   # rival prices land on the chart
        S('05', t0, pluck([74, 77, 79, 81, 84][k], 0.3, 0.25, 0.06), -19, pan=0.15 + 0.1 * k, rv=0.3)
    S('05', 3.95, line_draw(0.5, 74, 81), -19, rv=0.3)
    S('05', 4.45, ping(86), -13, pan=0.1, rv=0.5)                                             # your price, live from Creem
    S('05', 5.00, seq([81, 86], 0.07, dur=0.5, tau=0.11), -17, pan=0.4, rv=0.3)
    S('05', 6.52, mouse_click(), -13, pan=0.4); S('05', 6.55, whoosh(0.4, 600, 2600, -0.3, 0.3), -16)
    n13 = N_(13.3); tk = np.zeros(n13)
    for k in range(int(13.3 * 6)):   # days ticking by
        c = tick(100); i = int(k / 6 * SR); tk[i:i + len(c)] += c[:n13 - i] * (0.55 + 0.45 * (k % 6 == 0))
    S('05', 7.0, tk * ar(n13, 0.3, 0.6), -32, pan=0.7, rv=0.03)
    for t0, dur in ((7.4, 1.3), (8.6, 1.1), (9.9, 1.2), (11.1, 1.0), (12.2, 1.3), (13.9, 1.2), (15.6, 1.3), (16.5, 0.9), (18.0, 1.3), (18.9, 1.2), (20.1, 1.6)):
        S('05', t0, typing(dur), -28, pan=-0.75, rv=0.03)
    S('05', 8.50, ping(84), -14, pan=0.2, rv=0.5); S('05', 8.62, seq([79, 77], 0.08, dur=0.4, tau=0.09), -19, pan=0.2, rv=0.3)   # a new rival
    S('05', 9.55, whoosh(0.35, 700, 2600, 0.9, 0.3), -15)
    S('05', 9.70, seq([81, 82, 81, 82], 0.11, dur=0.45, tau=0.1), -12, pan=0.35, rv=0.35)     # news alert
    S('05', 11.00, seq([81, 88], 0.07, dur=0.6, tau=0.14), -16, pan=0.35, rv=0.4)            # ready
    S('05', 12.00, whoosh(0.3, 2200, 700, 0.3, 0.8), -18)
    for k in range(5):
        S('05', 12.55 + 0.19 * k, pluck(72 + 2 * k, 0.25, 0.25, 0.05), -20, pan=0.1 + 0.1 * k, rv=0.3)   # every rival raises
    up = lambda: seq([81, 86, 93], 0.07, dur=0.9, tau=0.28)
    S('05', 13.80, up(), -11, pan=-0.2, rv=0.5); S('05', 13.80, pluck(50, 0.3, 0.5, 0.05), -14)                   # price up, live in Creem
    S('05', 15.55, bloop(700, 220, 0.25), -15, pan=0.2, rv=0.3)                                                # a rival is gone
    S('05', 16.40, up(), -11, pan=-0.2, rv=0.5); S('05', 16.40, pluck(50, 0.3, 0.5, 0.05), -14)
    S('05', 17.95, ping(82), -14, pan=0.25, rv=0.5); S('05', 18.08, seq([77, 74], 0.09, dur=0.4, tau=0.1), -17, pan=0.25, rv=0.3)   # undercut
    S('05', 18.80, seq([86, 81], 0.08, dur=0.8, tau=0.24), -12, pan=-0.2, rv=0.5); S('05', 18.80, pluck(50, 0.3, 0.5, 0.05), -14)  # half a step down
    S('05', 20.48, mouse_click(), -13, pan=0.5); S('05', 20.50, whoosh(0.4, 600, 2600, 0.3, -0.3), -16)
    S('05', 20.95, rewind(music, T('05', 20.9), 1.0), -11, rv=0.2); S('05', 20.95, whoosh(1.0, 2600, 500, 0.7, -0.5), -16)
    for k, t0 in enumerate((21.07, 21.23, 21.47, 21.77, 21.93)):
        S('05', t0, tick(98 - 2 * k), -19, pan=0.4 - 0.15 * k)
    S('05', 22.00, pluck(45, 0.3, 0.5, 0.05), -12); S('05', 22.05, seq([74, 81], 0.07, dur=0.5, tau=0.12), -16, rv=0.3)
    S('05', 22.35, riser(0.85, 200, 900), -16, rv=0.3)
    S('05', 23.20, impact(1.0, 0.7, 1.7), -6, rv=0.6)
    S('05', 23.22, seq([74, 81, 86, 93], 0.05, dur=1.6, tau=0.45), -14, rv=0.7)
    S('05', 24.15, seq([86, 93], 0.07, dur=0.7, tau=0.2), -19, rv=0.5)

    # 08 the end: the end card turns to dust, the wordmark forms, three pillars, RUN TOMBOLA, power off
    S('08', 0.35, dust_burn(0.5), -14, rv=0.3)
    S('08', 0.45, dust_form(0.6), -11, rv=0.35)
    S('08', 1.05, impact(1.1, 0.8, 1.8), -5, rv=0.7); S('08', 1.07, seq([62, 69, 74, 81, 86, 93], 0.04, dur=1.8, tau=0.5), -13, rv=0.7)
    for k, t0 in enumerate((1.62, 1.98, 2.28)):                                    # evaluate / build, price, deploy / watch
        S('08', t0, pluck([74, 77, 81][k], 0.4, 0.25, 0.1), -15, pan=-0.3, rv=0.35); S('08', t0 + 0.12, beep(1760, 0.04), -25, pan=0.4)
    S('08', 2.42, keys(0.72, 11), -19, rv=0.05); S('08', 3.20, pluck(45, 0.2, 0.5, 0.04), -16)
    S('08', 4.78, power_down(0.33, 2400, 70), -9, rv=0.15); S('08', 4.80, kick(0.9), -9)   # the screen switches off
    S('08', 4.80, hp(noise(N_(0.2)), 3000) * expenv(N_(0.2), 0.03) * 0.5, -14, rv=0.1)
    return dry + reverb(send, make_ir(2.2, 0.4, 9)) * 0.6


# ---------------------------------------------------------------- voice
def tts(lines, voice, speed):
    """Make sure every line has a wav in vo/; returns their paths."""
    os.makedirs(VO_DIR, exist_ok=True); paths, jobs = [], []
    count = {}
    for clip, t, text in lines:
        count[clip] = count.get(clip, 0) + 1
        base = f'{clip}-{count[clip]:02d}'
        rec = os.path.join(VO_DIR, base + '.rec.wav')
        if os.path.exists(rec):
            paths.append(rec); continue
        h = hashlib.sha1(f'{voice}|{speed}|{text}'.encode()).hexdigest()[:8]
        p = os.path.join(VO_DIR, f'{base}.{voice}.{h}.wav'); paths.append(p)
        if not os.path.exists(p):
            jobs.append({'text': text, 'out': p})
    if jobs and voice == 'say':             # the macOS system voice: plainer, needs nothing installed
        for j in jobs:
            aiff = j['out'][:-4] + '.aiff'
            subprocess.run(['say', '-v', 'Daniel', '-r', str(int(175 * speed)), '-o', aiff, j['text']], check=True)
            subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', aiff, '-ar', '24000', '-ac', '1', j['out']], check=True); os.remove(aiff)
    elif jobs:
        py = os.path.join(KOKORO_HOME, 'ttsvenv', 'bin', 'python'); models = os.path.join(KOKORO_HOME, 'kokoro-models')
        if not (os.path.exists(py) and os.path.exists(os.path.join(models, 'kokoro-v1.0.onnx'))):
            sys.exit(f'{len(jobs)} voice line(s) are new and the Kokoro voice is not installed under {KOKORO_HOME}.\n'
                     'Install it as tts_kokoro.py describes and set KOKORO_HOME, or pass --voice say for the macOS voice on every line.')
        jp = os.path.join(VO_DIR, '_jobs.json'); json.dump({'voice': voice, 'speed': speed, 'jobs': jobs}, open(jp, 'w'))
        subprocess.run([py, os.path.join(HERE, 'tts_kokoro.py'), models, jp], check=True, stdout=subprocess.DEVNULL); os.remove(jp)
    return paths


def load_voice(path):
    sr, x = wavfile.read(path)
    x = x.astype(np.float64) / (32768.0 if x.dtype == np.int16 else 2147483648.0 if x.dtype == np.int32 else 1.0)
    if x.ndim == 2: x = x.mean(1)
    if sr != SR:
        g = np.gcd(SR, sr); x = sg.resample_poly(x, SR // g, sr // g)
    idx = np.flatnonzero(np.abs(x) > 0.012)   # trim the silence either side
    x = x[max(0, idx[0] - N_(0.01)):idx[-1] + N_(0.06)]
    return x * ar(len(x), 0.005, 0.04)


def voice_chain(x, style):
    x = hp(x, 85)
    env = np.sqrt(np.maximum(lp(x * x, 25, 1), 1e-12)); thr = db(-24)       # gentle 3:1 compression
    x = x * lp(np.where(env > thr, (env / thr) ** (1 / 3 - 1), 1.0), 30, 1)
    x = x / np.sqrt(np.mean(x[np.abs(x) > 0.02] ** 2)) * db(-21)            # every line at the same level
    if style == 'terminal':                                                 # a faint small-speaker layer under the clean voice
        g = np.tanh(bp(x, 400, 3200) * 4) / 4; hold = 4
        g = np.repeat(g[::hold], hold)[:len(x)]; g = np.round(g * 48) / 48
        x = x + lp(np.pad(g, (0, len(x) - len(g))), 5000) * db(-18)
    return x


def build_vo(voice, speed, style):
    paths = tts(VO, voice, speed)
    dry = np.zeros((NB, 2)); rows = []
    for (clip, t, text), p in zip(VO, paths):
        x = voice_chain(load_voice(p), style); t0 = T(clip, t)
        put(dry, t0, x); rows.append([clip, t0, t0 + len(x) / SR, text])
    if style == 'terminal':     # a short machine-room slap either side
        s = dry.mean(1); slap = np.zeros_like(dry); a, b = N_(0.037), N_(0.053)
        slap[a:, 0] = lp(s, 3500)[:-a]; slap[b:, 1] = lp(s, 3500)[:-b]
        wet = dry + slap * db(-16)
    else:
        wet = dry
    out = wet + reverb(dry, make_ir(0.9, 0.16, 21, 300, 5000)) * db(-22)
    print('\nvoice lines        start    end   gap to next')
    ok = True
    for k, (clip, a, b, text) in enumerate(rows):
        nxt = rows[k + 1][1] if k + 1 < len(rows) else TOTAL
        gap = nxt - b; flag = '' if gap >= 0.1 else '   <-- overlaps the next line' if k + 1 < len(rows) else '   <-- runs past the end'
        ok &= gap >= 0.1
        print(f'  {clip}  {a:7.2f} {b:7.2f}  {gap:5.2f}  {text}{flag}')
    return out, ok


# ---------------------------------------------------------------- mix
def duck_curve(vo, depth_db, hold=0.9):
    act = (uniform_filter1d((np.abs(vo).max(1) > 0.008).astype(float), N_(hold)) > 0.01).astype(float)
    sos = sg.butter(1, 1.6, 'low', fs=SR, output='sos')
    act = np.clip(sg.sosfiltfilt(sos, act), 0, 1)       # zero-phase: the bed starts dipping just before a line
    return (1 - (1 - db(depth_db)) * act)[:, None]


def master(x, target=-14.0, name='mix'):
    x = x[:NT].copy()
    x[-N_(0.35):] *= np.linspace(1, 0, N_(0.35))[:, None] ** 1.5
    tmp = os.path.join(OUT, f'_{name}.wav'); write_wav(tmp, x * 0.5)
    i, _ = loudness(tmp); os.remove(tmp)
    x = limit(x * 0.5 * db(target - i), -2.0)
    write_wav(tmp, x); _, tp = loudness(tmp); os.remove(tmp)
    return x * db(min(0.0, -1.0 - tp))


def mux(wav, mp4):
    src = os.path.join(CLIPS, FULL)
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', src, '-i', wav, '-map', '0:v:0', '-map', '1:a:0',
                    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-shortest', '-movflags', '+faststart', mp4], check=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--voice', default='af_heart', help='Kokoro voice id (af_heart, af_bella, bm_george, am_michael ...) or say for the macOS voice')
    ap.add_argument('--speed', type=float, default=1.0)
    ap.add_argument('--vo-style', default='terminal', choices=['terminal', 'clean'])
    ap.add_argument('--no-mux', action='store_true', help='write the wav files only')
    ap.add_argument('--ending', default='A', choices=['A', 'B', 'a', 'b'], help='which clip 02 ending the cut uses')
    ap.add_argument('--opener', default='dos', choices=['dos', 'dust'], help='which opener the cut uses')
    a = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    full = probe(os.path.join(CLIPS, FULL))
    if abs(full - TOTAL) > 0.1:
        print(f'! {FULL} is {full:.2f} s but its clips add up to {TOTAL:.2f} s: was the cut changed?')
    for m in STALE:
        print('! ' + m + ': check that clip against its cues')
    print(f'cut {TOTAL:.2f} s; clip starts ' + ', '.join(f'{k} {v:.2f}' for k, v in OFF.items()))

    music = build_music(); print('music done')
    sfx = build_sfx(music); print('effects done')
    vo, fits = build_vo(a.voice, a.speed, a.vo_style)

    dm, ds = duck_curve(vo, -10.0), duck_curve(vo, -4.0, 0.3)
    with_voice = master(music * db(-2) * dm + sfx * ds + vo * db(5), name='v')
    no_voice = master(music + sfx * db(1), name='n')
    for name, x in (('music', music[:NT] * 0.5), ('sfx', sfx[:NT] * 0.5), ('vo', vo[:NT]), ('mix-voice', with_voice), ('mix-no-voice', no_voice)):
        write_wav(os.path.join(OUT, name + '.wav'), x)
    print('\nloudness (LUFS, true peak dBFS)')
    for name in ('music', 'sfx', 'vo', 'mix-voice', 'mix-no-voice'):
        i, pk = loudness(os.path.join(OUT, name + '.wav')); print(f'  {name:13s} {i:6.1f}  {pk:5.1f}')
    if not a.no_mux:
        dst = os.path.join(CLIPS, 'with-sound'); os.makedirs(dst, exist_ok=True)
        tag = f'tombola-{OPENER}' + ('-ending-B' if ENDING == 'B' else '')
        for wav, mp4 in (('mix-voice.wav', tag + '-voice.mp4'), ('mix-no-voice.wav', tag + '-no-voice.mp4')):
            mux(os.path.join(OUT, wav), os.path.join(dst, mp4)); print('wrote', os.path.join(dst, mp4))
    if not fits:
        print('\n! some voice lines overlap: see the table above'); sys.exit(2)


if __name__ == '__main__':
    main()
