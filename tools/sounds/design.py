# every sound of the site. All in C: the page itself in C major, Code Name in C minor (a smoky club), so nothing ever clashes
from lib import *
def n(s): i=1 if len(s)<3 or s[1] not in '#b' else 2; return 'C C# D D# E F F# G G# A A# B'.split().index({'Db':'C#','Eb':'D#','Gb':'F#','Ab':'G#','Bb':'A#'}.get(s[:i],s[:i]))+12*(int(s[i:])+1)
CEL,GLO,BOX,VIB,MAR,XYL,TUB,NYL,JAZ,BAS,VLN,CEL2,TRM,PIZ,HRP,TIM,STR,SLO,CHO,OOH,TPT,TBN,TUBA,HMN,HRN,BRS,SAX,TEN,OBO,BSN,CLA,PIC,FLU,WHI,OCA,GLS,HAL,WRM,KAL,CRY,EPN,PNO=8,9,10,11,12,13,14,24,26,32,40,42,44,45,46,47,48,49,52,53,56,57,58,59,60,61,65,66,68,70,71,72,73,78,79,92,94,89,108,98,4,0
def seq(p,keys,step=.07,v=80,hold=.5,at=0,o=None,dv=0): return [[round(at+i*step,4),p,n(k),max(1,int(v+dv*i)),hold,o or {}] for i,k in enumerate(keys)]
def ch(p,keys,v=70,hold=.6,at=0,roll=0,o=None): return seq(p,keys,roll,v,hold,at,o)
BR=lambda k,at,v,h=.3: [at,40,k,v,h,{'drum':1}]     # the drummer's brushes
OR=lambda k,at,v,h=.5: [at,48,k,v,h,{'drum':1}]
# the double bass, an octave up where small speakers can still play it, with a soft marimba on top to carry the note
def bass(keys,step=.07,v=80,hold=.5,at=0): up=lambda k,o: k[:-1]+str(int(k[-1])+o); return seq(BAS,[up(k,1) for k in keys],step,v,hold,at)+seq(MAR,[up(k,2) for k in keys],step,int(v*.42),hold*.7,at)
S={}; G={}
def add(g,name,layers,**k): S[name]=mix(layers,**k); G[name]=g
soft=lambda k=1.: (K('click-tap-soft'),0,0,k)
# ---------------------------------------------------------------- the page: soft, short, out of the way (wood and stone, teacup's pick)
add('ui','tap',[(W('press'),0,0)],lv=-33)
add('ui','lift',[(W('drag-start'),0,0)],lv=-34.8)
add('ui','place',[(W('drop'),0,0)],lv=-33.2)
add('ui','open',[(W('open'),0,0)],lv=-31)
add('ui','close',[(W('close'),0,0)],lv=-32)
add('ui','on',[(W('toggle-on'),0,0)],lv=-31)
add('ui','off',[(W('toggle-off'),0,0)],lv=-31.5)
add('ui','save',[(P(ch(VIB,['C5','E5','G5'],66,1.2,0,.05)+ch(CEL,['C6'],50,.9,.15),1.6),0,0),(K('click-tap-soft'),0,-10)],lv=-26,room='club',amt=.12,out=.4)
add('ui','remove',[(W('remove-from-cart'),0,0)],lv=-31)
add('ui','error',[(P(seq(MAR,['D#4','D4'],.12,74,.12),.5),0,0),(tone(190,150,.1),0,-12),(tone(180,140,.1),.12,-12)],lv=-27.5,room='small',amt=.14)
add('ui','ok',[(P(seq(VIB,['E5'],0,60,.8)+seq(CEL,['E6'],0,44,.6),1.2),0,0),(K('pop-small-in'),0,-9)],lv=-29,room='club',amt=.10,sec=1.0,out=.4)
add('ui','bell',[(P(ch(VIB,['G5','C6'],64,1.4,0,.11),1.9),0,0),(P(seq(GLO,['G6'],0,30,.8,.11),1.2),0,-13)],lv=-26.5,room='club',amt=.14,out=.6)
for i,(k,s) in enumerate((('props-page-turn',1.),('props-page-turn',.9),('props-page-turn',1.1))): add('ui',f'page{i}',[(K(k),0,0,s)],lv=-29,hi=7000,room='small',amt=.10)
for i,s in enumerate((1.,.88,1.12)): add('ui',f'paper{i}',[(K('foley-paper-slide'),0,0,s),(K('foley-paper-touch'),.03,-7,s)],lv=-31.5,hi=6500,room='small',amt=.10)
for i,s in enumerate((1.,1.12,.9)): add('ui',f'card{i}',[(K('foley-card-slide'),0,-4,s),(K('click-tap-soft'),.06,0,.95*s)],lv=-31,hi=7500,room='small',amt=.12)
add('ui','pencil',[(K('foley-paper-touch'),0,0,1.25),(K('click-hover-soft'),0,-7)],lv=-33,hi=7000)
for i,k in enumerate(('C5','D5','E5','G5','A5','C6','D6','E6')): add('ui',f'step{i}',[(P(seq(MAR,[k],0,58,.35),.6),0,0),(K('click-tap-soft'),0,-9)],lv=-31,room='small',amt=.14)
add('ui','door',[(P(ch(VIB,['C4','G4','D5','E5'],62,1.8,0,.085)+ch(HRP,['C3','G5','C6'],52,1.6,.06,.12),2.6),0,0)],lv=-24.5,room='club',amt=.18,sec=2.4,out=.9)
# ---------------------------------------------------------------- Code Name: vibraphone, double bass and brushes after midnight
SNAP=lambda at,g=0,p=0: (band(K('click-snap-firm'),900,7500),at,g,1.0,p)
FLIP=lambda at=0,g=-6: (K('whoosh-fast-soft'),at,g-3,1.25)
cn=lambda name,layers,**k: add('codename',name,layers,**{**dict(room='club',amt=.16),**k})
cn('cn_sit',[(P(bass(['C2'],0,84,.35)+bass(['G2'],0,70,.4,.13),.9),0,0),SNAP(.26,-5,.2)],lv=-27)
cn('cn_deal',[(P([BR(40,0,54,1.3)],1.3),0,-7)]+[(K('click-tap-soft'),.02+.034*i+.00035*i*i,-3+(.10*i),.92+.018*i,(i%5-2)*.22) for i in range(25)]+[(P(ch(VIB,['C4','D#4','G4','A#4','D5'],58,1.5,0,.03),2.0),1.04,3)],lv=-25.5,sec=2.5,out=.8)
cn('cn_go',[SNAP(0,-2,-.25),SNAP(.24,0,.25),(P(bass(['C2'],0,86,.5)+seq(VIB,['G4','C5'],.12,70,.9,.0),1.4),.24,2)],lv=-25,sec=1.7,out=.6)
cn('cn_wait',[SNAP(0,-3),(P(bass(['G1'],0,76,.6),1.0),.02,2)],lv=-29)
cn('cn_clue',[(P(seq(VIB,['C5','D#5','G5'],.095,74,1.1)+bass(['C2'],0,80,.6)+[BR(51,0,46,.8),BR(38,.19,50)],1.8),0,0)],lv=-24.5,sec=1.7,out=.7)
for i,k in enumerate((1.,1.09,.93)): cn(f'cn_key{i}',[(K('click-tap-soft'),0,0,1.25*k),(P(seq(MAR,['G5'],0,30,.06),.2),0,-9,k)],lv=-35.5,amt=.06)
cn('cn_point',[(K('click-hover-soft'),0,0,1.15),(tone(740,740,.05,.002,5),0,-9)],lv=-34,room='small',amt=.12,lo=160)
for i,k in enumerate(('C5','D#5','F5','G5','A#5','C6','D#6','F6','G6')):
    low=('C4','D#4','F4','G4','A#4','C5','D#5','F5','G5')[i]
    cn(f'cn_yes{i}',[FLIP(),(K('click-tap-soft'),.075,-5),(P(seq(VIB,[k],0,82,1.1)+seq(MAR,[low],0,60,.4)+seq(CEL,[k],0,40,.6),1.5),.08,0)],lv=-25,sec=1.35,out=.55)
cn('cn_no',[FLIP(),(P(bass(['F1'],0,86,.22)+[BR(39,0,40)],.7),.08,0),(K('click-tap-medium'),.075,-9,.8)],lv=-26.5)
cn('cn_theirs',[FLIP(),(P(bass(['G#1'],0,88,.5)+seq(VIB,['G4','F#4'],.11,76,.5),1.2),.08,0)],lv=-25,sec=1.2,out=.4)
cn('cn_doom',[(K('riser-1s-soft'),0,-10),(K('impact-deep-hard'),1.10,1),(K('cinematic-metal-big'),1.10,-9,.8),(P(ch(BRS,['C3','G3','D#4','G4','B4'],104,1.5)+ch(PNO,['C1','C2','F#2'],112,2.4)+ch(TRM,['C4','D#4','F#4','B4'],70,2.4),3.4),1.11,-3),(P([OR(49,0,96,3)],3),1.10,-13)],lv=-14.5,room='hall',amt=.2,sec=4.4,out=1.8,lo=35)
cn('cn_tick',[(K('click-hover-medium'),0,0),(P(seq(MAR,['C5'],0,46,.1),.25),0,-4)],lv=-32.5,amt=.08)
cn('cn_hurry',[(K('click-hover-firm'),0,-4),(P(seq(MAR,['G5'],0,72,.15),.3),0,0)],lv=-30,amt=.12)
cn('cn_time',[(P(ch(VIB,['C4','F#4'],80,1.4)+bass(['C2'],0,88,.9),1.9),0,0)],lv=-24.5,sec=1.8,out=.8)
cn('cn_pass',[(P([BR(40,0,60,.5)],.7),0,-3),(P(bass(['G2','C2'],.15,74,.35),.9),.05,0)],lv=-28.5)
cn('cn_win',[(P(bass(['C2','D#2','F2','G2','C2'],.16,88,.3)+seq(VIB,['G4','A#4','C5','D#5','F5','G5'],.107,80,.8,.08)+ch(BRS,['C4','E4','G4','A4','D5'],96,.9,.8,.012)+ch(VIB,['C5','E5','G5','D6'],82,1.8,.8,.02)+[BR(38,0,56),BR(38,.32,56),BR(38,.64,62),BR(49,.8,84,2),BR(51,0,50),BR(51,.32,52)],3.4),0,0),SNAP(.16,-9,-.3),SNAP(.48,-9,.3)],lv=-19,sec=3.2,out=1.2)
cn('cn_lose',[(P(seq(VIB,['G5','F5','D#5','C5'],.21,70,.9)+bass(['C2','A#1','G#1','G1'],.21,80,.4)+ch(VIB,['D#4','G4','A#4'],54,1.6,.84,.03)+[BR(40,0,46,1)],2.7),0,0)],lv=-22,sec=2.6,out=1.1)
# ---------------------------------------------------------------- the other party games
pt=lambda name,layers,**k: add('party',name,layers,**{**dict(room='club',amt=.15),**k})
pt('deal',[(K('click-tap-soft'),.075*i,-1.5*(i%2),1+.05*i,(i-3)*.18) for i in range(7)]+[(P(ch(HRP,['C4','G4','D5','E5'],60,1.2,0,.03),1.6),.5,2)],lv=-26,sec=1.7,out=.6)
pt('turn',[(P(seq(HRP,['G4','C5','E5','G5'],.055,66,.9)+seq(CEL,['C6'],0,50,.7,.22),1.5),0,0)],lv=-26,sec=1.4,out=.5)
pt('dial',[(K('click-hover-soft'),0,0),(P(seq(MAR,['C5'],0,34,.08),.2),0,-5)],lv=-35.5,amt=.06)
pt('clue',[(P(seq(PIZ,['C5'],0,72,.2)+seq(CEL,['G5'],0,52,.6,.05),.9),0,0)],lv=-28)
pt('vote',[(K('click-tap-firm'),0,-3,.72),(P(seq(PIZ,['C3','G3'],.0,86,.3),.8),0,0),(tone(150,80,.12),0,-4)],lv=-25.5)
pt('tick0',[(K('click-hover-soft'),0,0),(P(seq(MAR,['C6'],0,40,.1),.25),0,-3)],lv=-32.5,amt=.08); pt('tick1',[(K('click-hover-soft'),0,0,.9),(P(seq(MAR,['A5'],0,40,.1),.25),0,-3)],lv=-32.5,amt=.08)
pt('drum',[(P([[.0+.052*i,TIM,n('C3') if i%2 else n('G2'),int(22+2.6*i),.2,{}] for i in range(24)]+[[0,TRM,n('G4'),50,1.5,{'vol':[[0,30],[.3,48],[.6,70],[.9,92],[1.2,118]]}],[0,TRM,n('C5'),50,1.5,{'vol':[[0,30],[.3,48],[.6,70],[.9,92],[1.2,118]]}]],1.7),0,0)],lv=-22,sec=1.6,out=.18,lo=50)
pt('right',[(P(seq(HRP,['C4','E4','G4','C5','E5','G5'],.036,74,1.1)+ch(GLO,['C6','E6'],52,1.0,.2,.05)+ch(VIB,['C5','E5','G5'],62,1.2,.2),1.9),0,0)],lv=-22.5,sec=1.8,out=.8)
pt('near',[(P(seq(HRP,['E4','G4','C5'],.06,68,1.0)+seq(VIB,['E5'],0,56,.9,.12),1.4),0,0)],lv=-25.5,sec=1.3,out=.5)
pt('wrong',[(P(seq(PIZ,['E4','D#4','D4'],.13,78,.2)+seq(BSN,['C3'],0,62,.45,.4),1.2),0,0)],lv=-25.5)
pt('caught',[(P(ch(BRS,['C4','D#4','G4','C5'],110,.24)+ch(BRS,['C4','E4','G4','C5','E5'],116,1.1,.3)+ch(TIM,['C3'],104,.8,.3)+[OR(49,.3,92,2)],2.2),0,0),(K('impact-deep-firm'),.3,-3)],lv=-18.5,sec=2.2,out=.9,lo=45)
pt('innocent',[(P(seq(CLA,['G4','F#4','F4','E4'],.2,74,.19)+seq(PIZ,['C3','C3','C3'],.2,70,.15)+seq(TUBA,['C2'],0,84,.6,.8),1.9),0,0)],lv=-23,sec=1.8,out=.5)
pt('win',[(P(seq(HRP,['C4','E4','G4','C5','E5','G5','C6'],.045,78,1.6)+ch(VIB,['C5','E5','G5','D6'],78,2.0,.32,.02)+ch(STR,['C4','G4','E5'],70,1.5,.3)+ch(BRS,['C4','E4','G4'],70,.9,.32)+ch(GLO,['C6','G6'],54,1.4,.34,.09)+[OR(49,.32,60,2.4)],3.3),0,0),(K('celebration-applause-small'),.42,-15)],lv=-19,sec=3.2,out=1.3)
pt('lose',[(P(seq(CLA,['E5','D#5','D5','C#5'],.24,72,.24)+seq(PIZ,['A3','G#3','G3','F#3'],.24,70,.2)+ch(VIB,['C4','E4','A4'],58,1.5,1.0,.04),2.7),0,0)],lv=-22.5,sec=2.5,out=1.0)
pt('hurry',[(tone(95,52,.13,.004,4,(1,.5,.22)),0,0),(tone(82,46,.15,.004,4,(1,.5,.22)),.21,-2.5)],lv=-25,room='small',amt=.1,lo=45)
# ---------------------------------------------------------------- the gifts: sleigh bells, harp, celesta
gf=lambda name,layers,**k: add('gifts',name,layers,**{**dict(room='club',amt=.2),**k})
def bells(times,v): # sleigh bells: many little bells at once
    r=np.random.default_rng(int(sum(times)*1000)); y=np.zeros((int((max(times)+.6)*SR),2))
    for t in times:
        for _ in range(9):
            f=r.uniform(2300,5400); m=int(.32*SR); q=np.arange(m)/SR; s=(np.sin(2*np.pi*f*q)+.45*np.sin(2*np.pi*f*1.507*q))*np.exp(-q/r.uniform(.035,.09))*np.minimum(1,q/.0015)*r.uniform(.4,1); a=int((t+r.uniform(0,.022))*SR); y[a:a+m]+=pan(np.stack([s,s],1),r.uniform(-.6,.6))[:len(y)-a]
    return y*v
for i,(ts,k) in enumerate((((0,.13,.26),1),((0,.11,.24,.35),.95),((0,.15,.27),1.05))): gf(f'rattle{i}',[(bells(ts,1),0,0),(noise(.06,120,700,.004,4),0,-14),(noise(.06,120,700,.004,4),ts[1],-16),(noise(.07,110,600,.004,4),ts[2],-13)],lv=-27.5,hi=7200)
gf('ribbon',[(P(seq(HRP,['C5','D5','E5','G5','A5','C6','D6','E6'],.026,58,.7),1.1),0,0),(K('foley-fabric-slide'),0,-9)],lv=-27.5,sec=1.1,out=.4)
gf('unwrap',[(K('foley-paper-slide'),0,-4),(K('foley-paper-slide'),.34,-5,.9),(K('foley-paper-touch'),.62,-5),(P([[.05*i,CEL,n(['G5','C6','D6','E6','G6'][i%5]),int(18+2.2*i),.3,{}] for i in range(22)],1.5),0,-3),(K('riser-1s-soft'),0,-13)],lv=-25.5,sec=1.35,out=.2)
gf('gift',[(P(seq(HRP,['C4','E4','G4','B4','D5','E5','G5','B5','D6','E6','G6'],.034,74,2.0)+ch(CEL,['C6','E6','G6','D7'],62,1.8,.36,.05)+ch(STR,['C3','G3','E4','B4','D5'],62,2.1,.3)+ch(CHO,['E4','G4','D5'],44,2.0,.34)+ch(GLO,['E6','C7'],46,1.4,.42,.12),3.6),0,0),(K('shimmer-medium-sparkle'),.34,-9),(K('whoosh-fast-soft'),0,-12,.8)],lv=-20,room='hall',amt=.2,sec=3.4,out=1.5)
gf('sparkle',[(K('shimmer-short-soft'),0,0),(P(seq(CEL,['E6','G6','C7'],.06,48,.6),1.1),.02,-3)],lv=-28.5,sec=1.1,out=.4)
gf('wax',[(K('click-tap-firm'),0,-2,.62),(tone(170,95,.13),0,-2),(P(seq(CEL,['C6','G6'],.05,40,.7),1.1),.09,-7)],lv=-25.5)
# ---------------------------------------------------------------- snow
def paff(k,seed):   # a snowball: a dull thump, the snow giving way, a few crumbs
    r=np.random.default_rng(seed); y=noise(.16,250,2600*k,.0015,7,.5); y=np.concatenate([y,np.zeros((int(.22*SR),2))]); t=tone(150*k,72,.11,.0015,4.5); y[:len(t)]+=t*1.1; c=noise(.03,900,5200,.001,6,.6)
    for j in range(9): a=int((.05+.2*r.random()**1.4)*SR); s=sp(c,r.uniform(.7,1.4)); y[a:a+len(s)]+=pan(s,r.uniform(-.6,.6))[:len(y)-a]*r.uniform(.05,.22)
    return y
for i,k in enumerate((1.,.9,1.1,.96)): add('ui',f'snow{i}',[(paff(k,i+5),0,0),(K('foley-fabric-touch'),0,-9,.9)],lv=-26,room='small',amt=.10,hi=7000)
for i,s in enumerate((1.,1.14)): add('ui',f'throw{i}',[(K('whoosh-fast-soft'),0,0,s)],lv=-31.5,hi=7000)
# ---------------------------------------------------------------- the pets, spoken by the orchestra
pe=lambda name,layers,**k: add('pets',name,layers,**{**dict(room='club',amt=.14),**k})
B=lambda *pts: {'bend':[list(p) for p in pts]}
def curve(a,b,t0,t1,m=12): return [(round(t0+(t1-t0)*i/m,3),a+(b-a)*(i/m)) for i in range(m+1)]
VOL=lambda *p: [list(x) for x in p]
pe('cat0',[(P([[0,HMN,n('E5'),92,.5,{'bend':curve(-3,2.5,0,.14)+curve(2.5,-4.5,.2,.5),'vol':VOL((0,60),(.06,110),(.25,120),(.42,70),(.5,20))}]],.75),0,0)],lv=-25.5,hi=6000)
pe('cat1',[(P([[0,HMN,n('G5'),88,.34,{'bend':curve(-4,1,0,.12)+curve(1,3.5,.16,.33),'vol':VOL((0,50),(.08,112),(.26,100),(.34,25))}]],.6),0,0)],lv=-26,hi=6000)
pe('rat',[(P([[0,PIC,n('E7')-12,84,.09,{'bend':curve(-3,3,0,.09)}],[.15,PIC,n('E7')-12,90,.13,{'ch':1,'bend':curve(-1,4,0,.05)+curve(4,-2,.06,.13)}]],.5),0,0)],lv=-28)
pe('crow',[(P([[0,TEN,n('D4'),112,.17,{'bend':curve(1.5,-3,0,.17)}],[0,BSN,n('D4'),100,.17,{'ch':1,'bend':curve(1.2,-3.4,0,.17)}],[.27,TEN,n('C#4'),108,.22,{'ch':2,'bend':curve(1.5,-4,0,.22)}],[.27,BSN,n('C#4'),96,.22,{'ch':3,'bend':curve(1.1,-4.4,0,.22)}]],.8),0,0)],lv=-26,hi=5200,top=3)
pe('duck',[(P([[0,OBO,n('A4'),118,.11,{'bend':curve(2,-2.5,0,.11)}],[.18,OBO,n('A4'),112,.11,{'ch':1,'bend':curve(1.6,-3,0,.11)}],[.36,OBO,n('G4'),118,.17,{'ch':2,'bend':curve(2.4,-4,0,.17)}]],.8),0,0)],lv=-26.5)
pe('penguin',[(P([[0,TBN,n('E3'),104,.15,{'bend':curve(-3,.5,0,.05)}],[.24,TBN,n('E3'),110,.28,{'ch':1,'bend':curve(-3,1,0,.06)+curve(1,-3,.16,.28)}]],.9),0,0)],lv=-25.5)
pe('frog',[(P([[0,BSN,n('F2'),106,.09,{'bend':curve(-2,4,0,.09)}],[.12,BSN,n('G#2'),114,.17,{'ch':1,'bend':curve(-3,5,0,.15)}],[0,'x' and 43,n('F2'),80,.25,{'ch':2,'bend':curve(-2,6,0,.25)}]],.7),0,0)],lv=-25)
pe('boo',[(P([[0,GLS,n('A4'),92,1.5,{'bend':[(t,2.6*np.sin(np.pi*min(1,t/1.3))+.35*np.sin(2*np.pi*5.4*t)) for t in np.round(np.linspace(0,1.5,60),3).tolist()],'vol':VOL((0,10),(.2,80),(.7,120),(1.2,70),(1.5,5))}],[0,OOH,n('A4'),84,1.5,{'bend':[(t,2.6*np.sin(np.pi*min(1,t/1.3))+.35*np.sin(2*np.pi*5.4*t)) for t in np.round(np.linspace(0,1.5,60),3).tolist()],'vol':VOL((0,10),(.2,80),(.7,120),(1.2,70),(1.5,5))}]],2.0),0,0)],lv=-25.5,room='hall',amt=.4,sec=2.8,out=1.2)
pe('snail',[(P([[0,OCA,n('E4'),70,.95,{'bend':curve(-4,2,0,.55)+curve(2,.5,.6,.95),'vol':VOL((0,20),(.2,90),(.7,100),(.95,20))}]],1.2),0,0),(K('pop-small-bubble'),.98,-7,.8)],lv=-27)
pe('dog',[(P([[0,TBN,n('G3'),112,.09,{'bend':curve(2,-4,0,.09)}],[0,BSN,n('G3'),104,.09,{'ch':1,'bend':curve(2,-4,0,.09)}],[.22,TBN,n('G3'),118,.13,{'ch':2,'bend':curve(3,-4.5,0,.13)}],[.22,BSN,n('G3'),110,.13,{'ch':3,'bend':curve(3,-4.5,0,.13)}]],.7),0,0),(noise(.03,300,2200),0,-20),(noise(.03,300,2200),.22,-18)],lv=-25)
pe('rabbit',[(P(seq(PIZ,['G4','C5','E5'],.13,70,.12)+[[.46,OCA,n('E6'),46,.07,{'ch':1,'bend':curve(-1,2,0,.07,6)}]],.8),0,0),(noise(.03,200,1200),0,-20),(noise(.03,200,1200),.13,-20)],lv=-27.5)
pe('hedgehog',[(P(sum([[[round(t,3),CLA,n('E5'),70+6*i,.06,{'ch':i,'bend':curve(-2,1.5,0,.06,6)}]] for i,t in enumerate((0,.1,.2,.42,.52))],[]),.8),0,0)]+[(noise(.05,900,3800,.01,4),t,-17) for t in (0,.1,.2,.42,.52)],lv=-28)
pe('otter',[(P([[0,PIC,n('A5'),90,.2,{'bend':curve(-3,4,0,.12)+curve(4,1,.13,.2)}]],.5),0,-2)]+[(K('click-tap-firm'),.34+.13*i,-3+i,1.35) for i in range(3)],lv=-27)
pe('monkey',[(P([[0,HRN,n('G4'),96,.13,{'bend':curve(-3,1,0,.13)}],[.2,HRN,n('G4'),100,.13,{'ch':1,'bend':curve(-3,1.5,0,.13)}],[.42,TEN,n('D5'),108,.12,{'ch':2,'bend':curve(1,-2,0,.12)}],[.58,TEN,n('E5'),114,.16,{'ch':3,'bend':curve(1.5,-3,0,.16)}]],1.0),0,0)],lv=-26)
pe('pig',[(P([[0,BSN,n('A2'),112,.12,{'bend':curve(-3,2,0,.12)}],[.2,BSN,n('A2'),116,.11,{'ch':1,'bend':curve(-3,3,0,.11)}],[.38,OBO,n('A3'),104,.22,{'ch':2,'bend':curve(-4,3,0,.1)+curve(3,-2,.11,.22)}]],.9),0,0),(noise(.1,300,1500,.01,3),0,-15),(noise(.09,300,1500,.01,3),.2,-14)],lv=-25.5)
pe('camel',[(P([[0,TBN,n('D3'),108,1.05,{'bend':curve(-3,1.5,0,.25)+curve(1.5,-1,.3,.6)+curve(-1,-5,.65,1.05),'vol':VOL((0,60),(.2,118),(.6,108),(1.05,30))}],[0,BSN,n('D3'),104,1.05,{'ch':1,'bend':curve(-3.2,1.2,0,.25)+curve(1.2,-1.4,.3,.6)+curve(-1.4,-5.5,.65,1.05),'vol':VOL((0,60),(.2,118),(.6,108),(1.05,30))}]],1.5),0,0)],lv=-24.5)
pe('chick',[(P(sum([[[round(t,3),PIC,n('A6')-12,82,.07,{'ch':i,'bend':curve(2.5,-2,0,.07,6)}]] for i,t in enumerate((0,.13,.36))],[]),.7),0,0)],lv=-28)
pe('turtle',[(P(seq(MAR,['C3','G2'],.55,80,.4)+seq(BSN,['C3'],0,50,.5,1.05,{'ch':1,'bend':curve(0,-2,.1,.5)}),1.9),0,0),(W('press'),0,-6,.7),(W('press'),.55,-6,.6)],lv=-27)
pe('crab',[(K('click-snap-firm'),t,-1.5*(i%2),1.05+.1*(i%2),(-.35,.35)[i%2]) for i,t in enumerate((0,.09,.24,.33,.42))],lv=-29,hi=7000)
pe('trex',[(P([[0,TUBA,n('D2'),120,1.0,{'bend':curve(-2,3,0,.22)+curve(3,-6,.3,1.0),'vol':VOL((0,50),(.2,124),(.6,110),(1.0,20))}],[0,TBN,n('D3'),118,1.0,{'ch':1,'bend':curve(-2,3.6,0,.22)+curve(3.6,-6.5,.3,1.0),'vol':VOL((0,50),(.2,124),(.6,110),(1.0,20))}],[0,BSN,n('G#2'),110,1.0,{'ch':2,'bend':curve(-2,2.6,0,.22)+curve(2.6,-6,.3,1.0),'vol':VOL((0,40),(.2,120),(.6,100),(1.0,20))}]],1.6),0,0),(noise(.9,120,900,.12,3),0,-12)],lv=-25.5,lo=50)
pe('dragon',[(P([[0,TBN,n('G2'),112,.4,{'bend':curve(-4,2,0,.4),'vol':VOL((0,40),(.35,120),(.4,90))}],[0,BSN,n('G2'),104,.4,{'ch':1,'bend':curve(-4.3,1.7,0,.4),'vol':VOL((0,40),(.35,120),(.4,90))}]],.9),0,-2),(noise(.95,260,3200,.16,3.2,.6),.34,-3)],lv=-26,hi=6500)
pe('owl',[(P([[0,OCA,n('G4'),92,.2,{'bend':curve(-1.5,0,0,.07)}],[.34,OCA,n('G4'),88,.14,{'ch':1}],[.56,OCA,n('G4'),96,.5,{'ch':2,'bend':curve(-1.5,0,0,.08)+curve(0,-2.2,.3,.5)}]],1.4),0,0)],lv=-26,amt=.24)
pe('bat',[(P(sum([[[round(i*.07,3),PIC,n('C7'),70+4*i,.045,{'ch':i,'bend':curve(-1,2.5,0,.045,5)}]] for i in range(4)],[]),.6),0,0)],lv=-28.5)
# ---------------------------------------------------------------- grand entrances
gr=lambda name,layers,**k: add('grand',name,layers,**{**dict(room='hall',amt=.18,lo=38),**k})
roll=lambda t,v0,v1,k='G2',every=.055: [[round(i*every,3),TIM,n(k),int(v0+(v1-v0)*(i*every/t)**1.6),.2,{}] for i in range(int(t/every))]
swell=lambda t: VOL(*[(round(t*i/10,2),int(18+109*(i/10)**1.7)) for i in range(11)])
TUTTI=lambda at,hold=2.4: ch(BRS,['C4','E4','G4','C5'],112,hold,at)+ch(HRN,['C3','G3','E4'],108,hold,at)+ch(TBN,['C2','C3','G3'],106,hold,at)+ch(TPT,['E5','G5','C6'],100,hold,at)+ch(STR,['C5','E5','G5','C6'],96,hold,at)+ch(TIM,['C3'],116,1.4,at)+ch(TUB,['C5'],74,2,at)+[OR(49,at,104,3.5),OR(35,at,104,1)]
gr('curtain',[(P(roll(1.9,24,104)+[[0,TRM,n(k),66,1.95,{'vol':swell(1.9)}] for k in ('G3','D4','F4','B4')]+[OR(59,.9,70,1.2)]+seq(HRP,['G3','B3','D4','F4','G4','B4','D5','F5','G5','B5','D6','F6','G6'],.045,78,1,1.36)+TUTTI(1.98),5.2),0,0),(K('celebration-applause-big'),2.05,-9),(K('whoosh-slow-soft'),.25,-12)],lv=-16,sec=5.4,out=2.0)
gr('fanfare',[(P(sum([ch(TPT,k,108,h,t) for t,h,k in ((0,.12,['G4','C5']),(.16,.12,['G4','C5']),(.32,.12,['G4','C5']),(.48,.36,['C5','E5']),(.88,.14,['G4','C5']),(1.06,.5,['E5','G5']))],[])+sum([ch(HRN,k,96,h,t) for t,h,k in ((0,.4,['C3','G3']),(.48,.36,['C3','G3']),(1.06,.5,['C3','E4']))],[])+[[t,TIM,n(k),100,.3,{}] for t,k in ((0,'C3'),(.48,'G2'),(.88,'G2'),(1.06,'C3'))]+[[1.36+.05*i,TIM,n('G2'),50+6*i,.1,{}] for i in range(6)]+TUTTI(1.68,1.9),4.6),0,0),(K('celebration-applause-small'),2.1,-13)],lv=-16,sec=4.7,out=1.7)
gr('thunder',[(K('cinematic-thunder-massive'),0,0),(P(ch(HAL,['C3','G3'],54,3)+ch(CHO,['C4','D#4','G4'],46,3,.3),4.2),.1,-9)],lv=-18.5,sec=4.8,out=1.8,amt=.08)
sw=.21; walk=['C2','E2','G2','A2','A#2','A2','G2','E2','C2']
gr('carpet',[(P([[round(i*sw*2,3),BAS,n(k)+12,98,.34,{}] for i,k in enumerate(walk)]+sum([ch(BRS,k,v,h,round(t*sw,3)) for t,h,v,k in ((2,.13,98,['E4','G4','A4','C5']),(3.33,.2,108,['E4','G4','A4','C5']),(6,.13,98,['E4','G4','A#4','D5']),(7.33,.42,110,['E4','G4','A#4','D5']),(12,.13,98,['F4','A4','C5']),(13.33,.13,104,['F#4','A4','C5']),(16,1.3,112,['G4','A4','C5','E5']))],[])+sum([[BR(51,round((2*i)*sw,3),66,.6),BR(51,round((2*i+1.33)*sw,3),44,.5)] for i in range(8)],[])+[BR(39,round((4*i+2)*sw,3),74) for i in range(4)]+[BR(49,round(16*sw,3),92,3)],5.2),0,0)]+[(K('mechanical-shutter-light'),t,-13,1,p) for t,p in ((.5,-.6),(.92,.5),(1.3,-.2),(1.9,.7),(2.35,-.5),(2.8,.2),(3.3,-.7))]+[(K('celebration-applause-small'),0,-20)],lv=-17.5,room='club',amt=.16,sec=5.0,out=1.6)
gr('portal',[(K('reverse-whoosh-medium-strong'),0,-3),(K('boom-drop-soft'),.84,0),(P(ch(HAL,['C3','G3','D4','E4'],74,2.2)+ch(CHO,['G4','B4','E5'],60,2.2)+seq(CRY,['E5','B5','G6'],.12,54,1.6,.08),3.4),.86,-2),(K('shimmer-long-soft'),.9,-8)],lv=-17,room='big',amt=.26,sec=4.4,out=2.0)
gr('cheer',[(K('celebration-applause-big'),0,0),(P(TUTTI(0,1.2),2.4),0,-8)],lv=-19,sec=3.8,out=1.5); gr('popper',[(K('celebration-popper'),0,0),(K('celebration-confetti'),.05,-4),(P(ch(GLO,['C6','E6','G6','C7'],52,1.0,.05,.04),1.5),0,-8)],lv=-18.5,sec=2.0,out=.6)
# ---------------------------------------------------------------- one long note of each instrument for the music boxes, at two heights
for nm,p,v,h,s in (('box',BOX,84,1.2,1.6),('pizz',PIZ,96,.5,.9),('sax',TEN,86,.42,.62),('steel',114,96,.9,1.2),('vib',VIB,88,1.3,1.6),('harp',HRP,92,1.2,1.5),('piano',PNO,86,.8,1.3),('kalimba',KAL,92,.7,1.0)):
    for j,k in enumerate((64,76)): S[f'n_{nm}{j}']=mix([(P([[0,p,k,v,h,{}]],s),0,0)],lv=-22,room='small',amt=.08,out=.3); G[f'n_{nm}{j}']='notes'

# how loud each family is next to the others
LIFT=dict(ui=3.5,codename=2.,party=1.5,gifts=2.,pets=2.5,grand=0,notes=0)
for k in S: S[k]=S[k]*10**(LIFT[G[k]]/20)
# the notes and chords must stay in tune, everything else may vary a little from one time to the next
LOOSE={k for k in S if k in ('tap','lift','place','cn_point','cn_no') or k.rstrip('0123456789') in ('page','paper','card','pencil','snow','throw','cn_key','rattle')}
