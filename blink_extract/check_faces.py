import json,struct,os,glob,re,sys
ROOT=sys.argv[1]
os.chdir(ROOT)
def glb_nodes(fn):
    b=open(fn,'rb').read()
    ln=struct.unpack('<I',b[8:12])[0]; off=12; js=None
    while off<ln:
        cl,ct=struct.unpack('<II',b[off:off+8]); off+=8
        d=b[off:off+cl]; off+=cl
        if ct==0x4E4F534A: js=json.loads(d); break
    return {n.get('name','') for n in js.get('nodes',[])} if js else set()
rows=[]
for f in sorted(glob.glob('optimized/characters/*.glb')):
    m=re.match(r'(chr_\d+_[a-z0-9]+)\.', os.path.basename(f))
    if not m: continue
    chr_=m.group(1); fj=f'faces/{chr_}.face.json'
    if not os.path.exists(fj): rows.append((chr_,'NO_FACE',0,0,'')); continue
    j=json.load(open(fj))
    ctrl=j['ctrls'].get('eye_thinkcloseeyes_a_L_ctrl')
    if not ctrl: rows.append((chr_,'NO_CLOSEEYE',0,0,'')); continue
    nodes=glb_nodes(f)
    names=[j['bones'][r[0]] for r in ctrl]
    miss=[n for n in names if n not in nodes]
    rows.append((chr_, 'OK' if not miss else 'MISS', len(names), len(j['bones']), ','.join(miss)))
for r in rows: print(f'{r[0]:22s} {r[1]:11s} closeBones={r[2]:2d} faceBones={r[3]:3d} {r[4]}')
print('---- summary ----')
from collections import Counter
print(Counter(r[1] for r in rows))
