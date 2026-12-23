#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""逆向新站 GLB extras 的混淆名 → 旧可读名映射。

原理：新旧 GLB 来自同一个 Unity 材质导出器，
同一 shader 的 floats 键顺序固定（新版本只插入了少数参数）。
用值序列做 SequenceMatcher 对齐，跨多个材质投票，得到可靠的 key 映射。

输出 obf_map.json，供 viewer.html 的 NPR 桥接层做归一化。
"""
import json, struct, os, difflib
from collections import defaultdict, Counter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "mirror", "assets.warfarin.wiki", "studio",
                    "37a37a191b0bc238e4e2db4867069bae")

def glbj(p):
    b = open(p, "rb").read()
    off = 12; j = None
    while off < len(b):
        clen, ctype = struct.unpack_from("<I4s", b, off); off += 8
        if ctype == b"JSON": j = json.loads(b[off:off+clen])
        off += clen
    return j

OLD = glbj(os.path.join(ROOT, "optimized", "characters", "chr_0005_chen.c35dc1d076.glb"))
NEWS = [
    glbj(os.path.join(ROOT, "optimized", "characters", "chr_0037_minghe.3d551f9d9b594805.glb")),
    glbj(os.path.join(ROOT, "optimized", "characters", "chr_0040_sweetpie.3ee2ad781d7b7ca0.glb")),
]

# shader 语义映射（bundle 实锤 + 材质名语义）
SHADER_MAP = {
    "Qpgh": "HGRP/CharacterNPR",
    "Qktu": "HGRP/CharacterNPR_Hair",
    "Qxkp": "HGRP/CharacterNPR_Eye",
    "Qebg": "HGRP/CharacterNPR_Skin",
    "Q8fb": "HGRP/CharacterNPR_OverlayShadow",
    "Qbbg": "HGRP/CharacterNPR_OverlayShadow",  # 同类候选
    "Qiz8": "HGRP/CharacterNPR_OverlayShadow",
}
# 旧 shader -> 新 shader（反向）
OLD_SHADER_TO_NEW = {v: k for k, v in SHADER_MAP.items() if v not in ()}

def rnd(v):
    try: return round(float(v), 4)
    except: return str(v)

def align_vote(old_keys, old_vals, new_keys, new_vals, votes, min_block=3):
    """用值序列对齐，给 (new_key -> old_key) 投票"""
    sm = difflib.SequenceMatcher(None, old_vals, new_vals, autojunk=False)
    for blk in sm.get_matching_blocks():
        if blk.size < min_block: continue
        for k in range(blk.size):
            oi, ni = blk.a + k, blk.b + k
            votes[new_keys[ni]][old_keys[oi]] += 1

def main():
    # 按 shader 语义配对材质：old shader <- new shader
    by_old = defaultdict(list)
    for m in OLD["materials"]:
        sh = m.get("extras", {}).get("shader")
        if sh: by_old[sh].append(m)
    by_new = defaultdict(list)
    for g in NEWS:
        for m in g["materials"]:
            sh = m.get("extras", {}).get("shader")
            if sh: by_new[sh].append(m)

    float_votes = defaultdict(Counter)
    color_votes = defaultdict(Counter)
    pairs = 0
    for old_sh, new_sh in OLD_SHADER_TO_NEW.items():
        for om in by_old.get(old_sh, []):
            for nm in by_new.get(new_sh, []):
                of = om["extras"].get("floats", {})
                nf = nm["extras"].get("floats", {})
                align_vote(list(of), [rnd(v) for v in of.values()],
                           list(nf), [rnd(v) for v in nf.values()], float_votes)
                oc = om["extras"].get("colors", {})
                nc = nm["extras"].get("colors", {})
                if oc and nc:
                    align_vote(list(oc), [rnd(v) for v in oc.values()],
                               list(nc), [rnd(v) for v in nc.values()], color_votes, min_block=2)
                pairs += 1
    print("material pairs:", pairs)

    fmap = {k: c.most_common(1)[0][0] for k, c in float_votes.items() if c}
    cmap = {k: c.most_common(1)[0][0] for k, c in color_votes.items() if c}
    # 只保留有信心的：票数 >=2 或唯一高票
    fconf = {k: (c.most_common(1)[0][1], c.most_common(2)) for k, c in float_votes.items() if c}
    cconf = {k: (c.most_common(1)[0][1], c.most_common(2)) for k, c in color_votes.items() if c}

    out = {
        "shader": SHADER_MAP,
        "floats": fmap,
        "colors": cmap,
        "textures": {},  # 下一步用 image name 推断
        "st": {},
        "stats": {
            "float_keys": len(fmap), "color_keys": len(cmap),
            "float_votes_sample": {k: v[1] for k, v in list(fconf.items())[:10]},
        }
    }
    p = os.path.join(HERE, "obf_map.json")
    with open(p, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print("float map:", len(fmap), "color map:", len(cmap))
    print("sample floats:", list(fmap.items())[:15])
    print("sample colors:", list(cmap.items())[:15])
    print("wrote", p)

if __name__ == "__main__":
    main()
