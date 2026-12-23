#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把两个新角色（明河/小刻）的非 optimized GLB 内联外链纹理，
生成 optimized/characters/ 下的自包含单文件 GLB。

复用 consolidate_glb.py 的 consolidate()（单一合并 BIN + 重算 bufferView 偏移），
只处理这两个新角色，避免全量重跑 34 个老角色。
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import consolidate_glb as cg

NEW_CHARS = [
    "chr_0037_minghe.3d551f9d9b594805.glb",
    "chr_0040_sweetpie.3ee2ad781d7b7ca0.glb",
]


def main():
    made = 0
    for fn in NEW_CHARS:
        src = os.path.join(cg.ROOT, "characters", fn)
        dst = os.path.join(cg.OUT, "characters", fn)
        if not os.path.exists(src):
            print(f"SKIP (源不存在): {src}")
            continue
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        cg.consolidate(src, dst)
        size = os.path.getsize(dst)
        src_size = os.path.getsize(src)
        print(f"OK {fn}: {src_size} -> {size} bytes (内联纹理 +{size - src_size})")
        made += 1
    print(f"完成：{made}/{len(NEW_CHARS)} 个新角色已生成 optimized 单文件")
    print(f"输出目录: {os.path.join(cg.OUT, 'characters')}")


if __name__ == "__main__":
    main()
