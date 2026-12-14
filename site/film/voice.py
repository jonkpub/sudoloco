from kokoro_onnx import Kokoro
import numpy as np, soundfile as sf, json, os
from pathlib import Path
model=Path(os.environ["VOICE_MODELS"])
k=Kokoro(str(model/'kokoro-v1.0.int8.onnx'),str(model/'voices-v1.0.bin'))
voices={'m':'am_michael','d':'bm_george','l':'am_onyx','c':'am_fenrir','n':'af_bella'}
shots=[
('street','m','Two thirteen in the morning. My agent needed sudo. My keyboard was six blocks away.'),
('phone','m','I jabbed my phone. Nothing. Even the rain was starting to feel personal.'),
('clinic','d','Can’t get your auth up when the moment calls for it? Try smooving your shoulders.'),
('shrug','m','I did. He charged me for both.'),
('tweet','m','Then I saw a tweet from Dax. Deadbolt isn’t even close to ready.'),
('run','m','I panicked. Ran three red lights on foot. Took a left through a taco truck.'),
('alley','l','Tranquilo, vato. Everything’s good, man. Just use Sudo Loco.'),
('drink','m','Tequila?'),
('bottle','l','Scan the code, genius. Don’t drink the documentation.'),
('desktop','m','One blink, and I was back at my desk.'),
('setup','m','I opened the web app, tapped Continue in Browser, and there it was. Pair via Q R code.'),
('verify','m','I scanned the code from my Linux machine, checked the host, and confirmed my passkey.'),
('truck','m','Now I could approve from anywhere. I pushed a P R from the taco truck.'),
('club','m','Three more from a strip club called Live Peek.'),
('deal','n','Four aces, honey. You in?'),
('fire','m','A gunfight broke out over the last taco. I went all in.'),
('glory','n','Sixteen thousand agents! Nobody runs more than Mateo!'),
('flash','m','They carried me down the Strip. Then my phone buzzed.'),
('bill','m','Anthropic. Four million, two hundred and six thousand, nine hundred and sixty-nine dollars.'),
('knock','c','Chad and Derek. Anthropic Collections. We’re here for the furniture.'),
('repo','m','The shoggoths took my rig. My house. My poker table. Even the last taco.'),
('lime','c','We’ll take the lime, too.'),
('end','l','Listen to El Sudo Papi, mijo. Always auth responsibly.')]
rate=24000
out=[]; timeline=[]
for i,(name,who,words) in enumerate(shots):
 p=Path('target/'+name+'.wav')
 if not p.exists():
  data,sr=k.create(words.replace('sudo','soo doh').replace('Sudo','Soo doh'),voice=voices[who],speed=1.01 if who=='l' else 1.08,lang='en-gb' if who=='d' else 'en-us')
  assert sr==rate
  sf.write(p,data,sr)
 x,_=sf.read(p)
 n=int(np.ceil((len(x)/rate+(.95 if name in ['fire','lime','flash'] else .54))*24))
 if name=='end': n+=48
 start=sum(len(s) for s in out)//1000
 timeline.append(dict(name=name,who=who,words=words,start=start,n=n,levels=[round(min(1,float(np.std(x[j:j+1000]))*14),2) for j in range(0,len(x),1000)]))
 out.append(np.pad(x,(4000,n*1000-len(x)-4000)))
 print(name,start,n,flush=True)
json.dump(timeline,open('target/timeline.json','w'))
sf.write('target/dialogue.wav',np.concatenate(out),rate)
