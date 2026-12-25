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
# ---------------------------------------------------------------- snow
def paff(k,seed):   # a snowball: a dull thump, the snow giving way, a few crumbs
    r=np.random.default_rng(seed); y=noise(.16,250,2600*k,.0015,7,.5); y=np.concatenate([y,np.zeros((int(.22*SR),2))]); t=tone(150*k,72,.11,.0015,4.5); y[:len(t)]+=t*1.1; c=noise(.03,900,5200,.001,6,.6)
    for j in range(9): a=int((.05+.2*r.random()**1.4)*SR); s=sp(c,r.uniform(.7,1.4)); y[a:a+len(s)]+=pan(s,r.uniform(-.6,.6))[:len(y)-a]*r.uniform(.05,.22)
    return y
for i,k in enumerate((1.,.9,1.1,.96)): add('ui',f'snow{i}',[(paff(k,i+5),0,0),(K('foley-fabric-touch'),0,-9,.9)],lv=-26,room='small',amt=.10,hi=7000)
for i,s in enumerate((1.,1.14)): add('ui',f'throw{i}',[(K('whoosh-fast-soft'),0,0,s)],lv=-31.5,hi=7000)
# how loud each family is next to the others
LIFT=dict(ui=3.5,codename=2.,party=1.5)
for k in S: S[k]=S[k]*10**(LIFT[G[k]]/20)
# the notes and chords must stay in tune, everything else may vary a little from one time to the next
LOOSE={k for k in S if k in ('tap','lift','place','cn_point','cn_no') or k.rstrip('0123456789') in ('page','paper','card','pencil','snow','throw','cn_key','rattle')}
