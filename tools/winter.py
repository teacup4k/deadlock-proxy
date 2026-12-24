"""Draws the snow, lights and pines and writes site/winter.css from winter.tpl.css. Run: python3 tools/winter.py"""
import os; HERE=os.path.dirname(os.path.abspath(__file__))
import random, urllib.parse
def uri(svg): return "url(\"data:image/svg+xml,"+svg.replace('"',"'").replace('#','%23').replace('<','%3C').replace('>','%3E')+"\")"
def f(x): return ('%.1f'%x).rstrip('0').rstrip('.')
def cap(w,h,seed,ends=True,top=6,drops=None,tile=False):
    """a lump of snow lying on an edge: soft top, uneven hanging bottom"""
    R=random.Random(seed); n=drops or max(4,round(w/22)); base=h*.52
    pts=[]; step=w/n
    for i in range(n+1): pts.append((i*step, base+R.uniform(-1.5,1.5)))
    if tile: pts[-1]=(w,pts[0][1])
    tops=[(w*i/6, top+R.uniform(-top*.55,top*.35)) for i in range(7)]
    if tile: tops[-1]=(w,tops[0][1])
    if ends: tops[0]=(4,top+4); tops[-1]=(w-4,top+4); pts[0]=(3,base); pts[-1]=(w-3,base)
    d=f"M{f(pts[0][0])} {f(pts[0][1])}"
    if ends: d+=f"C-2 {f(base-4)} -1 {f(top+3)} {f(tops[0][0])} {f(tops[0][1])}"
    else: d+=f"L0 {f(tops[0][1])}"
    for a,b in zip(tops,tops[1:]):
        m=(b[0]-a[0])*.5; d+=f"C{f(a[0]+m)} {f(a[1]-(0 if tile else 1))} {f(b[0]-m)} {f(b[1]-(0 if tile else 1))} {f(b[0])} {f(b[1])}"
    if ends: d+=f"C{f(w+1)} {f(top+3)} {f(w+2)} {f(base-4)} {f(pts[-1][0])} {f(pts[-1][1])}"
    else: d+=f"L{f(w)} {f(pts[-1][1])}"
    for a,b in reversed(list(zip(pts,pts[1:]))):
        dep=R.uniform(.18,.95)*(h-base-1.5); m=(b[0]-a[0])
        # from b back to a: a rounded drip
        d+=f"C{f(b[0]-m*.12)} {f(b[1]+dep*1.25)} {f(a[0]+m*.18)} {f(a[1]+dep*1.3)} {f(a[0])} {f(a[1])}"
    return d+"Z"
def capsvg(w,h,seed,**k):
    d=cap(w,h,seed,**k); gid=f"g{seed}"
    par="" if k.get('tile') else " preserveAspectRatio='none'"
    return uri(f"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 {w} {h}' width='{w}' height='{h}'{par}><defs><linearGradient id='{gid}' x1='0' y1='0' x2='0' y2='1'><stop offset='.35' stop-color='#fff'/><stop offset='1' stop-color='#C6DBE9'/></linearGradient></defs><path d='{d}' fill='url(#{gid})'/></svg>")
CAP_OP=capsvg(220,34,11,top=7,drops=9); CAP_TAB=capsvg(110,20,5,top=5,drops=5); CAP_EDGE=capsvg(360,26,23,ends=False,tile=True,top=6,drops=15); CAP_WIDE=capsvg(640,30,31,top=7,drops=24)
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
tpl=open(HERE+'/winter.tpl.css').read()
for k,v in dict(CAP_OP=CAP_OP,CAP_TAB=CAP_TAB,CAP_EDGE=CAP_EDGE,CAP_WIDE=CAP_WIDE,LIGHTS0=L0,LIGHTSA=LA,LIGHTSB=LB,FAR=FAR,NEAR=NEAR,H1=H1,BALL=BALL).items(): tpl=tpl.replace(f"@{k}@",v)
assert '@' not in tpl.replace('@media','').replace('@keyframes','').replace('@supports',''), [l for l in tpl.split('\n') if '@' in l and '@media' not in l and '@key' not in l][:3]
open(HERE+'/../site/winter.css','w').write(tpl); print(len(tpl))
