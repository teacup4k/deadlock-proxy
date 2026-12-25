import numpy as np, subprocess, sys, json
from scipy.signal import lfilter, bilinear_zpk, find_peaks
SR=48000
def dec(p, a=None, d=None):
    c=["ffmpeg","-v","error"]+(["-ss",str(a)] if a is not None else [])+(["-t",str(d)] if d else [])+["-i",p,"-ac","2","-ar",str(SR),"-f","f32le","-"]
    return np.frombuffer(subprocess.run(c,capture_output=True).stdout,dtype=np.float32).reshape(-1,2).astype(np.float64)
# ITU-R BS.1770 K weighting at 48 kHz
def kw(x):
    b1,a1=[1.53512485958697,-2.69169618940638,1.19839281085285],[1,-1.69065929318241,0.73248077421585]
    b2,a2=[1,-2,1],[1,-1.99004745483398,0.99007225036621]
    return lfilter(b2,a2,lfilter(b1,a1,x,axis=0),axis=0)
def mom(x,win=.1):   # loudest 100 ms, in LUFS
    y=kw(x); w=int(win*SR); e=(y**2).sum(1); 
    if len(e)<w: e=np.pad(e,(0,w-len(e)))
    c=np.cumsum(np.concatenate([[0],e])); m=(c[w:]-c[:-w])/w; return -0.691+10*np.log10(m.max()+1e-12)
def info(x):
    m=x.mean(1); X=np.abs(np.fft.rfft(m*np.hanning(len(m)))); f=np.fft.rfftfreq(len(m),1/SR); cen=(X**2*f).sum()/((X**2).sum()+1e-12)
    pk,_=find_peaks(X,height=X.max()*.12,distance=max(1,int(8*len(m)/SR))); pk=sorted(pk,key=lambda i:-X[i])[:8]
    nm=lambda h:"%s%d"%("C C# D D# E F F# G G# A A# B".split()[int(round(12*np.log2(h/440)+69))%12],int(round(12*np.log2(h/440)+69))//12-1)
    a=np.abs(m); env=np.convolve(a,np.ones(240)/240,'same'); t=np.argmax(env)/SR
    hi=(X[f>6000]**2).sum()/(X**2).sum()
    return dict(dur=round(len(m)/SR,2),mom=round(mom(x),1),peak=round(20*np.log10(np.abs(x).max()+1e-9),1),centroid=int(cen),over6k=round(100*hi,1),peakAt=round(t,3),notes=" ".join(nm(f[i]) for i in pk if f[i]>40))
if __name__=="__main__":
    M=json.load(open('/home/claude/deadlock-proxy/site/snd/sounds.js'))
    for k in sys.argv[1:]:
        f,a,d=M[k]; x=dec(f"/home/claude/deadlock-proxy/site/snd/{'grand' if f else 'sounds'}.mp3",a,d); print(k,info(x))
