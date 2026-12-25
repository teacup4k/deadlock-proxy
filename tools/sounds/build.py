# python3 build.py [folder]  (see README.md)
import lib, runpy, sys, os, json, subprocess, numpy as np
for turn in range(2):
    g=runpy.run_path('design.py')
    if not lib.want: break
    print('rendering',len(lib.want),'phrases'); lib.render()
S,G,LOOSE=g['S'],g['G'],g['LOOSE']; SR=lib.SR
# the legendary medal keeps the sound it has: two clips made by the first version of this tool
for k,grp in (('legend','legend'),('foil','ui')): y=lib.dec(f'{lib.HERE}/keep-{k}.flac'); S[k]=y; G[k]=grp
OUT=sys.argv[1] if len(sys.argv)>1 else f'{lib.HERE}/../../site/snd'; MARK,GAP=.02,.05; M={}
for f in os.listdir(OUT):
    if f.endswith('.mp3'): os.remove(f'{OUT}/{f}')
for grp in dict.fromkeys(G.values()):
    # a short click at the very start tells the page exactly where this browser put the beginning (mp3 decoders don't agree)
    head=np.zeros((int(.14*SR),2)); a=int(MARK*SR); head[a-2:a+3]=np.array([.3,.7,.95,.7,.3])[:,None]; parts=[head]; pos=len(head)
    for k in [k for k in S if G[k]==grp]:
        y=S[k]; M[k]=[grp,round(pos/SR,4),round(len(y)/SR,4)]+([1] if k in LOOSE else []); parts+=[y,np.zeros((int(GAP*SR),2))]; pos+=len(y)+int(GAP*SR)
    pcm=np.concatenate(parts); raw=(np.clip(pcm,-1,1)*32767).astype('<i2').tobytes()
    subprocess.run(['ffmpeg','-y','-v','error','-f','s16le','-ar',str(SR),'-ac','2','-i','-','-c:a','libmp3lame','-b:a','128k' if grp in ('ui','codename','legend') else '112k','-joint_stereo','1','-map_metadata','-1',f'{OUT}/{grp}.mp3'],input=raw,check=True)
    print(f"{grp:9s}{sum(1 for k in G if G[k]==grp):4d} sounds {pos/SR:6.1f} s {os.path.getsize(f'{OUT}/{grp}.mp3')//1024:5d} KB  peak {np.abs(pcm[len(head):]).max():.2f}")
json.dump(M,open(f'{OUT}/sounds.js','w'),separators=(',',':'))
