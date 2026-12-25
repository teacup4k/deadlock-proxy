"""Draws the snow, lights and pines and writes site/winter.css from winter.tpl.css. Run: python3 tools/winter.py"""
import os; HERE=os.path.dirname(os.path.abspath(__file__))
import random, re
def uri(svg): return "url(\"data:image/svg+xml,"+svg.replace('"',"'").replace('#','%23').replace('<','%3C').replace('>','%3E')+"\")"
def f(x): return ('%.1f'%x).rstrip('0').rstrip('.')
def curve(pts,close=True):
    """a smooth line through the points (Catmull-Rom as beziers)"""
    n=len(pts); g=lambda i: pts[i%n] if close else pts[max(0,min(n-1,i))]
    d=f"M{f(pts[0][0])} {f(pts[0][1])}"
    for i in range(n if close else n-1):
        a,b,c,e=g(i-1),g(i),g(i+1),g(i+2)
        d+=f"C{f(b[0]+(c[0]-a[0])/6)} {f(b[1]+(c[1]-a[1])/6)} {f(c[0]-(e[0]-b[0])/6)} {f(c[1]-(e[1]-b[1])/6)} {f(c[0])} {f(c[1])}"
    return d+("Z" if close else "")
def drips(x0,x1,base,lo,hi,seed,step=11):
    """the hanging edge, from right to left: round lumps that never look like lace"""
    R=random.Random(seed); out=[]; x=x1
    while x>x0+step*.7:
        w=min(R.uniform(.7,1.5)*step,x-x0); w=x-x0 if x-x0-w<step*.55 else w; d=R.uniform(lo,hi)*min(1,.45+w/step*.5); out+=[(x-w*.24,base+d*.86),(x-w*.52,base+d),(x-w*.80,base+d*.74),(x-w,base-R.uniform(0,.8))]; x-=w
    return out
# A cap is three pictures: a left end that lies round the corner, a middle that repeats a whole number of times, a right end.
# Where they meet the snow is always as thick, so a cap fits any width without being stretched.
def pieces(name,h,corner,joint,under,lo,hi,seed,mid=64,end=44,step=11,shade=1.4):
    T,B=joint,under; R=random.Random(seed+5)
    col=f"<linearGradient id='{name}' x1='0' y1='0' x2='0' y2='1'><stop offset='.3' stop-color='#fff'/><stop offset='.72' stop-color='#E6F1F8'/><stop offset='1' stop-color='#A9C8DC'/></linearGradient>"
    def pic(d,top,w,flip=False):
        body=f"<path d='{d}' fill='#05121C' opacity='.2' transform='translate(0 {shade})'/><path d='{d}' fill='url(#{name})'/><path d='{top}' fill='none' stroke='#9DBDD1' stroke-opacity='.55' stroke-width='.9'/>"
        if flip: body=f"<g transform='translate({w} 0) scale(-1 1)'>{body}</g>"
        return uri(f"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 {w} {h}' width='{w}' height='{h}' preserveAspectRatio='none'><defs>{col}</defs>{body}</svg>")
    # left end: up round the corner, along the top, back along the drips
    def side(sd):
        top=corner+[(end*.72,T-.8)]; low=drips(corner[-1][0]*.62,end-7,B,lo,hi*.8,sd,step)
        tl=curve(top,False); tl+=f"C{f(end*.85)} {f(T-.6)} {f(end-3)} {f(T)} {end} {f(T)}"
        d=tl+f"V{f(B)}"+curve([(end,B)]+low+[(corner[0][0]+3.2,corner[0][1]+1.8)],False)[len(f"M{end} {f(B)}"):]+f"C{f(corner[0][0]+1)} {f(corner[0][1]+2.4)} {f(corner[0][0]-.6)} {f(corner[0][1]+1.2)} {f(corner[0][0])} {f(corner[0][1])}Z"
        return d,tl
    ld,lt=side(seed); rd,rt=side(seed+3)
    # middle
    k=4; tp=[(mid*i/k,T+(0 if i in(0,k) else R.uniform(-1.7,1.1))) for i in range(k+1)]; tt=f"M0 {f(T)}"
    for a,b in zip(tp,tp[1:]): m=(b[0]-a[0])*.5; tt+=f"C{f(a[0]+m)} {f(a[1])} {f(b[0]-m)} {f(b[1])} {f(b[0])} {f(b[1])}"
    low=drips(5,mid-5,B,lo,hi,seed+9,step)
    md=tt+f"V{f(B)}"+curve([(mid,B)]+low+[(0,B)],False)[len(f"M{mid} {f(B)}"):]+"Z"
    return pic(ld,lt,end),pic(md,tt,mid),pic(rd,rt,end,True)
# the tab: 9px round corners, the cap starts 2px outside and 9px above it
TAB=pieces('t',18,[(1,14.5),(1.6,9.5),(5.2,6),(12,4.3)],4,9.5,1.6,5,4,mid=62,end=26,step=15)
# the portraits: corners cut at 12px, the cap starts 5px outside and 13px above the frame
FRAME=pieces('o',38,[(1.4,27.5),(3,20),(8.5,12.5),(17,6.3),(27,4.6)],5,16.5,3,10,21,mid=96,end=48,step=22,shade=2.4)
# the sheet: 10px round corner
EDGE=pieces('s',22,[(1,16),(1.8,10.5),(6,6.8),(14,5)],4.6,12.5,1,5,33,mid=150,end=30,step=22)
def paper_snow():
    """snow along the torn top of the newspaper in the masthead: it goes into site/masthead.svg (the sheet of paper leans, so does the snow). Run tools/masthead.mjs after it"""
    p=HERE+'/../site/masthead.svg'; h=open(p).read(); q=h.index('<g filter="url(#wm-shadow)"><path d="M')
    pts=[tuple(map(float,m)) for m in re.findall(r'[ML]([\d.]+),([\d.]+)',h[q:h.index('Z',q)])]
    edge=[pts[0]]
    for x in pts[1:]:
        if x[0]<edge[-1][0]: break
        edge.append(x)
    y=lambda x: min((abs(e[0]-x),e[1]) for e in edge)[1]
    R=random.Random(8); x1=edge[-1][0]; xs=[2+i*(x1-4)/26 for i in range(27)]
    H=[9,12,8,11,14,10,7,9,13,15,11,8,10,14,12,8,7,11,15,13,9,8,12,14,10,8,9]
    top=[(x,y(x)-H[i%len(H)]*min(1,(i+.9)/2.4,(26.9-i)/2.4)) for i,x in enumerate(xs)]
    low=[]; x=x1-3
    while x>6: w=min(R.uniform(13,31),x-2); d=R.uniform(2.5,9); low+=[(x-w*.25,y(x-w*.25)+d*.86+2),(x-w*.52,y(x-w*.52)+d+2),(x-w*.8,y(x-w*.8)+d*.75+2),(x-w,y(x-w)+R.uniform(.5,2))]; x-=w
    low=[q for q in low if q[0]>9]+[(5,y(5)+6),(1,y(2)+7)]
    d=curve([(-1.5,y(2)+2)]+top+[(x1+2.5,y(x1)+2),(x1+2,y(x1)+7)]+low)
    g=f'<!--snow--><g><defs><linearGradient id="wms" x1="0" y1="0" x2="0" y2="1"><stop offset=".3" stop-color="#fff"/><stop offset="1" stop-color="#BBD5E5"/></linearGradient></defs><path d="{d}" fill="#0A1E2D" opacity=".28" transform="translate(1 3)"/><path d="{d}" fill="url(#wms)"/></g><!--/snow-->'
    h=re.sub(r'<!--snow-->.*?<!--/snow-->','',h,flags=re.S); a=h.index('</svg>'); open(p,'w').write(h[:a].rstrip()+'\n'+g+'\n'+h[a:])
paper_snow()
# ---- the lights: a wire from hook to hook with five bulbs; two sets so they can take turns
cols=['#E2574C','#F3C14B','#58B07A','#74C2EA','#F6EBD0']
def bulbs(on,W=400):
    import math
    out=''
    n=10
    for i in range(n):
        x=W*(i+.5)/n; half=W/2; u=(x%half)/half; y=7+4*16*u*(1-u)*.95
        c=cols[i%5]; lit=(i%2==on)
        out+=f"<g transform='translate({f(x)} {f(y)}) rotate({f((u-.5)*-26)})'>"
        if lit: out+=f"<circle cy='13' r='15' fill='{c}' opacity='.24'/><circle cy='13' r='9' fill='{c}' opacity='.34'/><path d='M-3 5h6l1 2c4 5 1 13-4 14c-5-1-8-9-4-14z' fill='{c}'/><path d='M-2 9c-1 3 0 6 1 8' stroke='#fff' stroke-width='1.4' stroke-linecap='round' fill='none' opacity='.8'/>"
        out+="</g>"
    return out
def wire(W=400):
    out="<path d='M0 7Q100 39 200 7T400 7' transform='scale(1)' fill='none' stroke='#33566C' stroke-width='1.8'/>".replace("Q100 39 200 7T400 7","Q100 39 200 7Q300 39 400 7")
    n=10
    for i in range(n):
        x=W*(i+.5)/n; u=(x%200)/200; y=7+4*16*u*(1-u)*.95; c=cols[i%5]
        out+=f"<g transform='translate({f(x)} {f(y)}) rotate({f((u-.5)*-26)})'><path d='M-3 5h6l1 2c4 5 1 13-4 14c-5-1-8-9-4-14z' fill='{c}' opacity='.42'/><rect x='-3.4' y='-1' width='6.8' height='7' rx='1.4' fill='#274252'/></g>"
    return out
S=lambda inner,w,h: uri(f"<svg xmlns='http://www.w3.org/2000/svg' width='{w}' height='{h}' viewBox='0 0 {w} {h}'>{inner}</svg>")
L0,LA,LB=S(wire(),400,56),S(bulbs(0),400,56),S(bulbs(1),400,56)
# ---- pines
def pine(x,base,h,w):
    d=f"M{f(x)} {f(base-h)}"; t=4; right=[];
    for i in range(1,t+1):
        y=base-h+h*.92*i/t; ww=w*(.30+.70*i/t)/2
        right.append((x+ww,y)); 
        if i<t: right.append((x+ww*.46,y-h*.035))
    for p in right: d+=f"L{f(p[0])} {f(p[1])}"
    d+=f"L{f(x+w*.05)} {f(base-h*.08)}V{f(base+4)}H{f(x-w*.05)}V{f(base-h*.08)}"
    for p in reversed(right): d+=f"L{f(2*x-p[0])} {f(p[1])}"
    return d+"Z"
def forest(W,H,n,seed,hmin,hmax,ground,col,snow):
    R=random.Random(seed); d=''; s=''
    for i in range(n):
        x=W*(i+.5)/n+R.uniform(-.3,.3)*W/n; h=R.uniform(hmin,hmax); w=h*R.uniform(.46,.6)
        if x-w/2<2 or x+w/2>W-2: continue
        gy=H-ground+R.uniform(-3,5)
        d+=pine(x,gy,h,w)
        s+=f"M{f(x)} {f(gy-h)}l{f(w*.12)} {f(h*.17)}l{f(-w*.07)} {f(-h*.02)}l{f(-w*.05)} {f(h*.05)}l{f(-w*.06)} {f(-h*.05)}l{f(-w*.06)} {f(h*.03)}Z"
    g=f"M0 {f(H-ground)}C{f(W*.2)} {f(H-ground-10)} {f(W*.3)} {f(H-ground+8)} {f(W*.5)} {f(H-ground)}S{f(W*.8)} {f(H-ground-8)} {W} {f(H-ground)}V{H}H0Z"
    return S(f"<path d='{d}' fill='{col}'/><path d='{s}' fill='{snow}'/><path d='{g}' fill='{snow}'/>",W,H)
FAR=forest(900,210,15,3,70,130,34,'#1A3548','#274A61'); NEAR=forest(1240,240,9,8,110,200,26,'#0E212F','#35607C')
FLAKE="<g stroke='#B08A3E' stroke-width='1.5' stroke-linecap='round' fill='none'><path d='M66 0v12M60.8 3l10.4 6M60.8 9l10.4-6M64.4 1.6l1.6 1.6 1.6-1.6M64.4 10.4l1.6-1.6 1.6 1.6'/></g>"
H1=S(f"<path d='M0 6h52M80 6h52' stroke='#B08A3E' stroke-width='2'/>{FLAKE}<circle cx='57' cy='6' r='1.5' fill='#B08A3E'/><circle cx='75' cy='6' r='1.5' fill='#B08A3E'/>",132,12)
BALL=S("<defs><radialGradient id='b' cx='.35' cy='.3' r='.8'><stop offset='.2' stop-color='#fff'/><stop offset='1' stop-color='#A9C6DA'/></radialGradient></defs><circle cx='16' cy='16' r='13' fill='url(#b)' stroke='#5C7F97' stroke-width='1.2'/><path d='M10 21c2 2 5 3 8 2M20 9l1 1M12 12l1 0' stroke='#8FB0C6' stroke-width='1.4' stroke-linecap='round' fill='none'/>",32,32)
# ---- the falling snow: two pictures that repeat. The page only slides them down, so the snow costs nothing to draw
def flakes(size,seed,kinds):
    R=random.Random(seed); out=''; put=[]
    for n,r,o in kinds:
        d=''
        for _ in range(n):
            for _ in range(40):                                  # not two on top of each other, none over the edge
                x,y=R.uniform(r+1,size-r-1),R.uniform(r+1,size-r-1)
                if all((x-a)**2+(y-b)**2>(size*.055)**2 for a,b in put): break
            put.append((x,y)); d+=f"M{f(x)} {f(y)}h0"
        out+=f"<path d='{d}' stroke-width='{f(r*2)}' opacity='{o}'/>"
    return S(f"<g fill='none' stroke='#fff' stroke-linecap='round'>{out}</g>",size,size)
SNOW1=flakes(420,4,[(24,.9,.55),(14,1.2,.6)]); SNOW2=flakes(640,7,[(18,1.5,.7),(9,2,.8),(6,2.7,.88)])
tpl=open(HERE+'/winter.tpl.css').read()
for k,v in dict(TAB_L=TAB[0],TAB_M=TAB[1],TAB_R=TAB[2],OP_L=FRAME[0],OP_M=FRAME[1],OP_R=FRAME[2],SH_L=EDGE[0],SH_M=EDGE[1],SH_R=EDGE[2],LIGHTS0=L0,LIGHTSA=LA,LIGHTSB=LB,FAR=FAR,NEAR=NEAR,H1=H1,BALL=BALL,SNOW1=SNOW1,SNOW2=SNOW2).items(): tpl=tpl.replace(f"@{k}@",v)
assert '@' not in tpl.replace('@media','').replace('@keyframes','').replace('@supports',''), [l for l in tpl.split('\n') if '@' in l and '@media' not in l and '@key' not in l][:3]
open(HERE+'/../site/winter.css','w').write(tpl); print(len(tpl))
