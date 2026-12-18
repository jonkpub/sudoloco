"""Original cue score, Foley and dialogue mix. Run after voice.py with numpy and soundfile."""
import os
prefix='desk-' if os.environ.get('DESK_CUT') else ''
import json
from pathlib import Path

import numpy as np
import soundfile as sf

target = Path(__file__).resolve().parent.parent / 'target'
shots = json.loads((target / 'timeline.json').read_text())
voice, rate = sf.read(target / (prefix+'dialogue.wav'))
assert rate == 24000 and voice.ndim == 1
assert len(voice) == (shots[-1]['start'] + shots[-1]['n']) * rate // 24
t0 = {s['name']: s['start'] / 24 for s in shots}
duration = len(voice) / rate
rng = np.random.default_rng(6127)
music, effects = np.zeros((2, len(voice), 2), dtype=np.float32)
tau = 2 * np.pi


def clock(seconds):
    return np.arange(round(seconds * rate)) / rate


def db(a):
    return 20 * np.log10(max(1e-10, a))


def hz(midi):
    return 440 * 2 ** ((midi - 69) / 12)


def noise(t, lo, hi):
    """Soft band limits for wind, brushed percussion and resonant effects."""
    x = rng.normal(size=len(t))
    n = 1 << (len(t) - 1).bit_length()
    f = np.fft.rfftfreq(n, 1 / rate)
    shape = (1 - np.exp(-(f / lo)**4)) * np.exp(-(f / hi)**4)
    y = np.fft.irfft(np.fft.rfft(x, n) * shape)[:len(t)]
    return y / np.std(y)


def play(start, x, gain, pan=0., stem=effects):
    i = round(start * rate)
    if i < 0:
        x, i = x[-i:], 0
    n = min(len(x), len(stem) - i)
    if n <= 0:
        return
    # Preserve transients while keeping all clipped cue boundaries click-free.
    y = x[:n] * gain
    k = min(n, 200)
    y[-k:] *= np.linspace(1, 0, k)
    stem[i:i+n, 0] += y * np.sqrt(1 - pan)
    stem[i:i+n, 1] += y * np.sqrt(1 + pan)


def chime(start, freq, gain, length=.85, pan=.2):
    t = clock(length)
    x = sum(np.sin(tau * freq * ratio * t) * np.exp(-fall * t / length) * amp
            for ratio, fall, amp in [(1, 5, 1), (2.68, 10, .48), (4.1, 17, .24)])
    play(start, x, gain, pan)
    play(start + .135, x, gain * .2, -pan)


def hiss(start, length, lo, hi, gain, pan=0., swell=False):
    t = clock(length)
    env = np.sin(np.pi * t / length)**2 if swell else np.exp(-6*t / length)
    play(start, noise(t, lo, hi) * env, gain, pan)


def buzz(start):
    t = clock(.28)
    phase = tau * (104 * t + .38 * np.sin(tau * 12 * t))
    x = np.tanh(2.8 * np.sin(phase)) + .35 * np.sin(phase * 2)
    for off in (0, .36):
        play(start + off, x * np.sin(np.pi*t/.28)**.55, .11, .25)


def note(start, key, length, gain, pan, patch):
    t = clock(length)
    f = hz(key)
    phase = tau * f * t
    if patch == 'bass':
        p = phase + .23 * (1 - np.exp(-55*t))
        x = np.sin(p) + .59*np.sin(2*p)*np.exp(-3*t) + .32*np.sin(3*p)*np.exp(-8*t)
        x += .16 * noise(t, 350, 1150) * np.exp(-75*t)
        env = (1 - np.exp(-230*t))*np.exp(-2.6*t/length)
    elif patch == 'keys':
        p = phase + np.exp(-9*t) * (1.6*np.sin(phase*2.003))
        x = .7*np.sin(p) + .3*np.sin(phase*1.004) + .2*np.sin(3.007*phase)*np.exp(-3*t)
        env = (1 - np.exp(-180*t))*np.exp(-3.7*t/length)
    elif patch == 'horn':
        p = phase - 1.8*(1-np.exp(-36*t)) + .26*np.sin(tau * 5 * t)*np.minimum(1,t*3)
        x = np.sin(p) + .33*np.sin(2*p) + .23*np.sin(3*p) + .08*np.sin(4*p)
        x += .04*noise(t, 510, 1800)
        env = (1 - np.exp(-14*t))*np.maximum(0, 1-t/length)**1.3
    elif patch == 'pad':
        x = np.sin(phase) + .5*np.sin(phase*.992) + .4*np.sin(phase*1.006)
        env = np.sin(np.pi*t/length)**1.5
    else:  # Bright, slightly detuned club stabs.
        x = sum(np.sin(phase*i + .02*i * np.sin(35*t)) / i for i in range(1, 7))
        env = (1 - np.exp(-220*t))*np.exp(-4*t/length)
    play(start, x*env, gain, pan, music)
    if patch in ('horn', 'keys'):
        play(start + .248, x*env, gain*.18, -pan, music)


def drum(start, kind, level=1.):
    if kind == 'kick':
        t = clock(.39)
        p = tau * (47*t + 3.1*(1-np.exp(-36*t)))
        play(start, np.sin(p)*np.exp(-12*t), .175*level, 0, music)
    elif kind == 'clap':
        t = clock(.19)
        x = noise(t, 720, 6000) * np.exp(-24*t)
        for dt in (0, .013, .027):
            play(start+dt, x, .05*level, dt*18-.2, music)
    else:
        t = clock(.21)
        x = noise(t, 5300, 9900) * np.exp(-32*t)
        play(start, x, .035*level, rng.uniform(-.5,.5), music)


# D minor, a falling ninth, then the same refrain in the final shot.
voicings = [(38, [53,57,60,64]), (34, [53,57,60,62]),
            (31, [50,53,57,58]), (33, [49,55,58,65])]
def noir(start, end, beat, melody=True):
    for bar, at in enumerate(np.arange(start, end-.1, 4*beat)):
        root, chord = voicings[bar%4]
        for b, shift in ((0, 0), (2,7), (3.65, -1)):
            if at+b*beat < end:
                note(at+b*beat,root+shift,1.55*beat,.125 if b==0 else .076,-.08,'bass')
        for idx, key in enumerate(chord):
            note(at+idx*.022,key,2.9*beat,.045,-.34,'keys')
        for b in (0.,1.,1.66,2.,3.,3.66):
            when = at + b*beat
            if when < end:
                drum(when,'hat',.5 if b % 2 else .8)
        if melody and bar%2==0:
            for b,key,length in ((.62,69,.92),(1.65,68,.31),(2,65,1.3),(3.63,60,1.65)):
                if at+b*beat < end-.15:
                    note(at+b*beat,key,length*beat,.057,.29,'horn')


noir(0, t0['clinic'], .78)
noir(t0['alley'], t0['desktop'], .84)
noir(t0['desktop'], t0['club'], .74, False)
noir(t0['end'], duration-2.7, .68)
for i,key in enumerate([38,50,53,57,64,69]):
    note(duration-2.47+i*.05,key,2.1,.064 if i else .13,-.2+i*.07,'keys')

# Slow heart monitor at the clinic, then racing piano figures and footsteps.
for s in np.arange(t0['clinic'], t0['shrug'], 1.26):
    chime(s+.07, 770, .026, .16, -.45)
    drum(s+.16, 'kick', .34)
    drum(s+.32, 'kick', .22)
for i,key in enumerate([72,67,61]):
    note(t0['shrug']+1.85+i*.135,key,.82,.084,.32,'keys')
for name,last,step in [('tweet','alley',.218), ('bill','lime',.335)]:
    for i,at in enumerate(np.arange(t0[name], t0[last]-.2, step)):
        note(at, [50,53,57,60,61,57,53,48][i%8], .72, .046, (-1)**i*.3,'keys')
        if i%8==0:
            note(at, [38,34,31,33][i//8%4], step*8,.128,0,'bass')
            for p in (50,56):
                note(at-.2, p,step*11,.038,.3,'pad')

# Club drops on the cut. Confetti, handclaps and rising chant over the groove.
for i,at in enumerate(np.arange(t0['club'], t0['flash']+2.15, .492)):
    drum(at,'kick')
    drum(at+.246,'hat',1.42)
    if i%2:
        drum(at,'clap')
    root = [38,34,41,33][i//4%4]
    note(at+.115,root+(12 if i%4==3 else 0),.375,.12,-.1,'club')
    for k in (0,3 if root==38 else 4,7):
        note(at+.245,root+24+k,.19,.037,.32,'club')
    if i%4==3:
        note(at+.39,root+31,.22,.035,-.37,'club')

# A close, uneven curtain of rain and a distant rolling thunderclap.
for pan in [-.7,.7]:
    for at in np.arange(-1,t0['desktop'],2):
        t = clock(4)
        gain = .008 if t0['clinic']-1 < at < t0['tweet'] else .015
        play(at, noise(t,330,5900)*np.sin(np.pi*t/4)**2, gain, pan)
for at in rng.uniform(.1,t0['desktop'],195):
    if not t0['clinic'] < at < t0['tweet']:
        hiss(at,.075,1100,6100,.036,rng.uniform(-.88,.88))
for at in (.15, t0['run']+1.75, t0['bill']):
    hiss(at,3.3,43,124,.095,-.28)
buzz(t0['phone']+.06)
buzz(t0['flash']+2.97)
chime(t0['tweet'],1120,.067,.71)
chime(t0['tweet']+.12,1450,.061,.6)
for i,at in enumerate(np.arange(t0['run']+.25,t0['alley']-.1,.3)):
    hiss(at,.165,90,360,.11,(-1)**i*.35)
    hiss(at+.033,.23,500,3600,.039,(-1)**i*.4)

# Glass, code scan, typing and passkey confirmation.
for at in (t0['drink']-.27,t0['bottle']+.08,t0['end']+4.7):
    chime(at,1300,.08,1.35,-.35)
    chime(at+.075,1756,.048,.94,.46)
hiss(t0['desktop']-.52,.98,110,2800,.071,.22,True)
for at in rng.uniform(t0['desktop']+.4,t0['desktop']+2.35,18):
    hiss(at,.053,450,4600,.075,rng.uniform(-.3,.3))
for at in (t0['setup']+2.3,t0['verify']+.62,t0['verify']+4.81,t0['truck']+1.75):
    chime(at,659,.048,.52)
    chime(at+.135,988,.048,.62)
for at in np.arange(t0['deal']-.1,t0['deal']+1.1,.31):
    hiss(at,.175,1300,7300,.083,-.42,True)
    hiss(at+.117,.09,250,800,.10,.4)

# Pulp-comic bursts and slapback in the club.
for i,off in enumerate([.05,.34,1.71,1.83,2.1,3.97]):
    at = t0['fire']+off
    side = (-1)**i*.65
    hiss(at,.127,300,8550,.24,side)
    hiss(at,.69,55,270,.19,side)
    hiss(at+.135,.6,180,1740,.06,-side)
    if i in (1,4):
        t=clock(.42)
        play(at+.08,np.sin(tau*(2100*t-1250*t*t))*np.sin(np.pi*t/.42)**3,.057,-side)

for at in [t0['glory']-.3,t0['glory']+2.15]:
    hiss(at,3.8,300,2200,.046,.14,True)
    for _ in range(42):
        t=clock(rng.uniform(.7,2.15))
        pitch=rng.uniform(195,430)
        x=np.sin(tau*(pitch*t + 15*t*t - 11*t**3))
        play(at+rng.uniform(.05,1.75),x*np.sin(np.pi*t/t[-1])**2,.013,rng.uniform(-.88,.88))
    for _ in range(44):
        hiss(at+rng.uniform(.22,2.7),.085,880,3900,.046,rng.uniform(-.7,.7))

for off in (-.42,-.18,.065):
    at = t0['knock']+off
    hiss(at,.18,98,490,.17,-.44)
    drum(at,'kick',.68)
for at in (t0['bill']+.1, t0['knock']+1.7, t0['repo']-.1, t0['repo']+2.45):
    t=clock(2.33)
    phase=tau*(53*t - 5*t*t + .34*np.sin(t*18) + .1*np.sin(t*41))
    x=np.tanh(2.3*np.sin(phase)+.6*np.sin(phase*2.3))
    x+=.46*noise(t,69,415)
    play(at,x*np.sin(np.pi*t/t[-1])**2,.114,.21)
    for _ in range(8):
        hiss(at+rng.uniform(.1,1.9),.31,280,1160,.04,rng.uniform(-.67,.67),True)
chime(t0['lime']+1.5,998,.04,.57)

# Keep the center free for the narrators. Match voice loudness by shot,
# sidechain the stereo stems in 10ms windows, then round the highest peaks.
for s in shots:
    a = s['start'] * 1000
    chunk = voice[a:a+s['n']*1000]
    chunk *= np.clip(.092 / max(np.std(chunk), .01), .7, 2.3)
block = 240
rms = np.sqrt(np.mean(np.pad(voice,(0,-len(voice)%block)).reshape(-1,block)**2,axis=1))
duck = np.clip(rms/.038, 0, 1)
for i in range(len(duck)-2,-1,-1):
    duck[i] = max(duck[i], .88*duck[i+1])
for i in range(1,len(duck)):
    duck[i] = max(duck[i], .962*duck[i-1])
duck = np.interp(np.arange(len(voice)), np.arange(len(duck))*block, duck)[:,None]
music *= .76 - .41 * duck
effects *= .85 - .42 * duck
voice = .87 * np.tanh(voice * 1.52)
mix = voice[:,None] + music + effects
mix = .96 * np.tanh(mix/.96)
mix[-int(rate*.65):] *= np.linspace(1,0,int(rate*.65))[:,None]
sf.write(target/(prefix+'mix.wav'),mix,rate,subtype='PCM_16')
for name, stem in [('speech',voice),('score',music),('foley',effects),('mix',mix)]:
    print(f'{name:8s} RMS {db(np.std(stem)):.1f} dBFS, peak {db(np.max(np.abs(stem))):.1f} dBFS')
speech = duck[:,0] > .85
print(f'Voiced sections: speech is {db(np.std(voice[speech])/np.std((music+effects)[speech])):.1f} dB above backing.')
print(sf.info(target/(prefix+'mix.wav')))
