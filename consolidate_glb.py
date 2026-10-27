#!/usr/bin/env python3
# 把 GLB 外置的 ../textures/<hash>.bin 贴图内联进 GLB 的 BIN chunk，
# 产出自包含单文件 GLB（每次模型加载只需 1 次 HTTP 请求）。
# 采用「单一合并 BIN + 重算所有 bufferView 绝对偏移」的规范做法。
# 原 GLB 与 textures/ 目录保持不变；输出到 <root>/optimized/<sub>/<file>.glb
import json, struct, os, glob, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "mirror", "assets.warfarin.wiki", "studio",
                    "37a37a191b0bc238e4e2db4867069bae")
OUT = os.path.join(ROOT, "optimized")


def read_glb(path):
    with open(path, "rb") as f:
        magic, ver, length = struct.unpack("<4sII", f.read(12))
        assert magic == b"glTF", "not glb"
        json_bytes = bin_bytes = None
        while True:
            hdr = f.read(8)
            if len(hdr) < 8:
                break
            clen, ctype = struct.unpack("<II", hdr)
            data = f.read(clen)
            if ctype == 0x4E4F534A:
                json_bytes = data
            elif ctype == 0x004E4942:
                bin_bytes = data
    return json.loads(json_bytes.decode("utf-8")), bin_bytes


def align4(n):
    return (n + 3) & ~3


def consolidate(src_path, dst_path):
    g, bin0 = read_glb(src_path)
    buffers = g.get("buffers", [])

    # 每个原始 buffer 在新 BIN 中的起始偏移
    base_of = {}
    new_bin = bytearray(bin0)
    for i, b in enumerate(buffers):
        uri = b.get("uri", "")
        if "textures/" in uri:
            # 外置贴图文件：读入并追加到合并 BIN
            h = os.path.splitext(os.path.basename(uri.split("?")[0]))[0]
            tex_path = os.path.join(ROOT, "textures", h + ".bin")
            with open(tex_path, "rb") as tf:
                data = tf.read()
            if len(new_bin) % 4:
                new_bin += b"\x00" * (4 - len(new_bin) % 4)
            base_of[i] = len(new_bin)
            new_bin += data
        else:
            # 已在 BIN 中的 buffer（几何体），保留原位
            base_of[i] = b.get("byteOffset", 0)

    # 所有 bufferView 重基到单一 buffer（index 0），绝对偏移 = base_of[原buffer] + 原bufferView.offset
    new_views = []
    for bv in g.get("bufferViews", []):
        old_buf = bv.get("buffer", 0)
        old_off = bv.get("byteOffset", 0)
        nb = dict(bv)
        nb["buffer"] = 0
        nb["byteOffset"] = base_of[old_buf] + old_off
        new_views.append(nb)
    g["bufferViews"] = new_views

    # buffers 合并为单一 buffer（无 uri）
    g["buffers"] = [{"byteLength": len(new_bin)}]

    # 写出 GLB
    json_bytes = json.dumps(g, separators=(",", ":")).encode("utf-8")
    if len(json_bytes) % 4:
        json_bytes += b" " * (4 - len(json_bytes) % 4)
    bin_bytes = bytes(new_bin)
    if len(bin_bytes) % 4:
        bin_bytes += b"\x00" * (4 - len(bin_bytes) % 4)
    total = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
    with open(dst_path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, total))
        f.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack("<II", len(bin_bytes), 0x004E4942))
        f.write(bin_bytes)


def main():
    files = (glob.glob(os.path.join(ROOT, "characters", "*.glb")) +
             glob.glob(os.path.join(ROOT, "weapons", "*.glb")))
    os.makedirs(OUT, exist_ok=True)
    done = 0
    for src in files:
        sub = os.path.basename(os.path.dirname(src))
        name = os.path.basename(src)
        dst = os.path.join(OUT, sub, name)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        consolidate(src, dst)
        done += 1
        if done % 20 == 0 or done == len(files):
            print(f"  {done}/{len(files)} done")
    print(f"完成：{done} 个模型已合并到 {OUT}")


if __name__ == "__main__":
    main()
