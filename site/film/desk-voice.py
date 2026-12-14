"""Remix only the interactive cut. Run after voice.py using the same VOICE_MODELS."""
import os, json, subprocess
from pathlib import Path
import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro
model = Path(os.environ['VOICE_MODELS'])
engine = Kokoro(str(model/'kokoro-v1.0.int8.onnx'),str(model/'voices-v1.0.bin'))
audio,sr=sf.read('target/dialogue.wav')
shots={s['name']:s for s in json.loads(Path('target/timeline.json').read_text())}
phrases={
 'truck':'At the taco truck, my phone buzzed. Build failed. Quick Shell showed me the diff.',
 'club':'I watched the fix roll in on Live Peek.'
}
for key, phrase in phrases.items():
    s=shots[key]
    voice,rate=engine.create(phrase,voice='am_michael',speed=1.11,lang='en-us')
    assert sr==rate==24000
    length=s['n']*1000
    start=s['start']*1000
    # Fit within the original camera cut, preserving pitch.
    sf.write('target/line.wav',voice,sr)
    speed=max(.89,len(voice)/(length-8500))
    print(key, speed)
    subprocess.run(['ffmpeg','-loglevel','error','-y','-i','target/line.wav','-af',f'atempo={speed}','target/trim.wav'],check=True)
    voice,_=sf.read('target/trim.wav')
    assert len(voice)+4000<=length
    audio[start:start+length]=0
    audio[start+4000:start+4000+len(voice)]=voice
sf.write('target/desk-dialogue.wav',audio,sr)
import runpy
os.environ['DESK_CUT']='1'
runpy.run_path('film/mix.py')
subprocess.run(['ffmpeg','-v','error','-y','-i','target/desk-mix.wav','-c:a','aac','-b:a','128k','-movflags','+faststart','public/night.m4a'],check=True)
