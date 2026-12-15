import json,math
tracks=json.load(open('output/tracks.json'))
def trip(t):
 t+=1.24
 u=t%10
 return int(t//10)*7.2+(u if u<3.5 else u-(u-3.5)**2/1.7 if u<4.35 else 3.925 if u<6.3 else 3.925+(u-6.3)**2/1.7 if u<7.15 else u-2.8)-1.24
def changed(seq):
 return any(v!=seq[0] for v in seq)
def components(a):
 return [[v[:3] for v in a],[v[3:7] for v in a],[v[7:] for v in a]]
