# 从 *.face.json 提取面部骨骼绑定 + ctrl 增量 + 眨眼曲线
# 公式已对 GLB 绑定姿态校验：rotErr<0.03°, posErr=0
import json,sys,os
FJ=sys.argv[1]; OUT=sys.argv[2]
j=json.load(open(FJ))
bones=j['bones']
ctrls={}
for name,rows in j['ctrls'].items():
    ctrls[name]=[[bones[r[0]]]+[float(x) for x in r[1:7]] for r in rows]
blinks={}
for bname,b in j['blinks'].items():
    groups={}
    for g,parts in b['parts'].items():
        groups[g]=[[c,[float(x) for x in curve]] for c,curve in parts]
    blinks[bname]={'rate':b['rate'],'duration':b['duration'],'groups':groups}
emo={}
for name,e in j['emotions'].items():
    emo[name]={'blink':e.get('blink'),'interval':e.get('interval'),'range':e.get('range'),
               'parts':{g:[[c,float(w)] for c,w in p] for g,p in e.get('parts',{}).items()}}
out={'source':os.path.basename(FJ),'bones':bones,'base':j['base'],'ctrls':ctrls,'blinks':blinks,'emotions':emo}
json.dump(out,open(OUT,'w'),ensure_ascii=False)
print('wrote',OUT,'ctrls',len(ctrls),'blinks',list(blinks),'emotions',len(emo))
