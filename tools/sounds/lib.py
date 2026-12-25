# the workbench: clips, notes, simple tones, rooms, levels
import numpy as np, subprocess, json, hashlib, os
from scipy.signal import lfilter, butter, sosfilt, fftconvolve, resample_poly
from fractions import Fraction
SR=48000; HERE=os.path.dirname(os.path.abspath(__file__)); KIT=f'{HERE}/npm/sfx-brain-kit/audio'; UIS=f'{HERE}/../../node_modules/uisfx/sounds'
idx={f[:-4]:os.path.join(d,f) for d,_,fs in os.walk(KIT) for f in fs if f.endswith('.wav')}
_c={}; want={}
def dec(p): return np.frombuffer(subprocess.run(['ffmpeg','-v','error','-i',p,'-ac','2','-ar',str(SR),'-f','f32le','-'],capture_output=True).stdout,dtype=np.float32).reshape(-1,2).astype(np.float64).copy()
def K(name,a=0,b=None):                      # a clip of the kit, trimmed to where it starts
    if name not in _c:
        y=dec(idx[name] if name in idx else name); e=np.abs(y).max(1); on=np.where(e>e.max()*.01)[0][0]; _c[name]=y[max(0,on-24):]/ (e.max()+1e-9)
    y=_c[name]; return y[int(a*SR):int(b*SR) if b else None].copy()
def W(cue):                                   # wood and small stones: the clicks teacup picked
    if 'w:'+cue not in _c: y=dec(f'{UIS}/organic/{cue}.ogg'); e=np.abs(y).max(1); on=np.where(e>e.max()*.01)[0][0]; _c['w:'+cue]=y[max(0,on-24):]/(e.max()+1e-9)
    return _c['w:'+cue].copy()
def P(notes,sec):                            # a phrase on the soundfont: [(at, program, key, velocity, hold, {options})]
    k=hashlib.md5(json.dumps([notes,sec],sort_keys=True).encode()).hexdigest()[:14]; f=f'{HERE}/raw/{k}.f32'
    if not os.path.exists(f): want[k]=dict(name=k,sec=sec,notes=notes); return np.zeros((int(sec*SR),2))
    y=np.fromfile(f,dtype=np.float32).reshape(-1,2).astype(np.float64); return y/(np.abs(y).max()+1e-9)
def render():
    if not want: return False
    json.dump(list(want.values()),open(f'{HERE}/phrases.json','w')); subprocess.run(['node','render.mjs','phrases.json'],cwd=HERE,check=True); want.clear(); return True
def sp(y,k):                                  # faster and higher, or slower and lower
    if k==1: return y
    fr=Fraction(1/k).limit_denominator(400); return resample_poly(y,fr.numerator,fr.denominator,axis=0)
def env(n,a=.002,d=None,curve=4.):            # quick attack, exponential fall
    t=np.arange(n)/SR; e=np.minimum(1,t/max(a,1e-5)); return e*(np.exp(-curve*t/d) if d else 1)
def tone(f0,f1=None,sec=.1,a=.002,curve=5.,harm=(1,),glide=1.):  # a round tone that may slide
    n=int(sec*SR); t=np.arange(n)/SR; f1=f1 or f0; f=f0+(f1-f0)*(t/sec)**glide; ph=2*np.pi*np.cumsum(f)/SR; y=sum(g*np.sin(ph*(i+1)) for i,g in enumerate(harm)); y=y*env(n,a,sec,curve); return np.stack([y,y],1)
_r=np.random.default_rng(11)
def noise(sec,lo=200,hi=8000,a=.002,curve=6.,wide=.3):
    n=int(sec*SR); m=_r.standard_normal(n); s=_r.standard_normal((n,2)); y=m[:,None]*(1-wide)+s*wide; return band(y,lo,hi)*env(n,a,sec,curve)[:,None]
def band(y,lo=None,hi=None,o=2):
    if lo: y=sosfilt(butter(o,lo,'hp',fs=SR,output='sos'),y,axis=0)
    if hi: y=sosfilt(butter(o,min(hi,SR*.49),'lp',fs=SR,output='sos'),y,axis=0)
    return y
def shelf(y,f,db):                            # high shelf
    A=10**(db/40); w=2*np.pi*f/SR; c,s=np.cos(w),np.sin(w); al=s/2*np.sqrt(2); b=[A*((A+1)+(A-1)*c+2*np.sqrt(A)*al),-2*A*((A-1)+(A+1)*c),A*((A+1)+(A-1)*c-2*np.sqrt(A)*al)]; a=[(A+1)-(A-1)*c+2*np.sqrt(A)*al,2*((A-1)-(A+1)*c),(A+1)-(A-1)*c-2*np.sqrt(A)*al]; return lfilter(np.array(b)/a[0],np.array(a)/a[0],y,axis=0)
def pan(y,p): g=np.cos((p+1)*np.pi/4),np.sin((p+1)*np.pi/4); return y*np.array(g)*np.sqrt(2)
def fade(y,i=0,o=.02):
    n=len(y); 
    if i: k=min(n,int(i*SR)); y[:k]*=np.sin(np.linspace(0,np.pi/2,k))[:,None]**2
    if o: k=min(n,int(o*SR)); y[-k:]*=np.cos(np.linspace(0,np.pi/2,k))[:,None]**2
    return y
def ir(sec,bright,pre=.012,seed=3):           # a smooth room: noise whose top dies first, a little wider than the sound itself
    r=np.random.default_rng(seed); n=int(sec*1.3*SR); t=np.arange(n)/SR; out=np.zeros((n,2))
    for lo,hi,k in ((150,500,1.),(500,1500,1.),(1500,4000,.72),(4000,bright,.42)):
        if hi<=lo: continue
        out+=band(r.standard_normal((n,2)),lo,hi,2)*np.exp(-6.9*t/(sec*k))[:,None]*(1 if hi<4000 else .7)
    out=np.concatenate([np.zeros((int(pre*SR),2)),out]); out[:, :]*=1; k=int(.006*SR); out[int(pre*SR):int(pre*SR)+k]*=np.linspace(0,1,k)[:,None]
    return out/np.sqrt((out**2).sum(0).mean())
ROOM=dict(small=ir(.28,5000,.004,1),club=ir(.85,6500,.012,2),hall=ir(1.9,7500,.02,3),big=ir(3.2,6500,.03,4))
def wet(y,room,amt): 
    w=np.stack([fftconvolve(y[:,c],ROOM[room][:,c]) for c in (0,1)],1); out=np.zeros_like(w); out[:len(y)]+=y; return out+band(w,180,None)*amt
b1,a1=[1.53512485958697,-2.69169618940638,1.19839281085285],[1,-1.69065929318241,0.73248077421585]; b2,a2=[1,-2,1],[1,-1.99004745483398,0.99007225036621]
def mom(x,win=.1):                            # how loud the loudest tenth of a second is (LUFS)
    y=lfilter(b2,a2,lfilter(b1,a1,x,axis=0),axis=0); w=int(win*SR); e=(y**2).sum(1); e=np.pad(e,(0,max(0,w-len(e)+1))); c=np.cumsum(np.concatenate([[0],e])); return -.691+10*np.log10(((c[w:]-c[:-w])/w).max()+1e-12)
def mix(layers,lv=-28,room=None,amt=.12,lo=60,hi=None,sec=None,out=.05,top=0):
    # layers: (sound, at seconds, gain dB, speed, pan)
    L=[]; 
    for l in layers:
        y,at,g,k,p=(list(l)+[0,0,1,0][len(l)-1:])[:5]; y=sp(y,k); y=pan(y,p) if p else y; L.append((int(at*SR),y*10**(g/20)))
    n=max(a+len(y) for a,y in L); o=np.zeros((n,2))
    for a,y in L: o[a:a+len(y)]+=y
    o=band(o,lo,hi); o=shelf(o,5000,top) if top else o
    if room: o=wet(o,room,amt)
    e=np.abs(o).max(1); last=np.where(e>e.max()*.0025)[0]; o=o[:last[-1]+1] if len(last) else o
    if sec: o=o[:int(sec*SR)]
    # levelled by what a phone's little speaker plays (above 200 Hz), without letting the deep end run away on headphones
    o=fade(o,0,min(out,len(o)/SR/2)); m=max(mom(band(o,200)),mom(o)-4.5); o=o*10**((lv-m)/20); pk=np.abs(o).max(); 
    if pk>.82: o=np.tanh(o/.82*1.02)*.82                 # a soft ceiling
    return o
