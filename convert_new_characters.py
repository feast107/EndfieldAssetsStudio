#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 2026-12 改版后的源站角色（catalog-v8 + .bin GLB）转换成现有 viewer 能加载的格式。

源站新结构（hash c0727135872664fd4c33eabd73c925dd）：
  models/<hash>.bin        = 标准 glTF 2.0 GLB（扩展名伪装成 .bin）
    内部 buffer uri = '../textures/<hash>'   （无扩展名）
  textures/<hash>.bin      = 外链纹理（webp）
  data/catalog-v8.json     = 清单：models/<id>.model.{glb,bytes}

现有 viewer 期望（本地镜像 hash 37a37a191b0bc238e4e2db4867069bae）：
  characters/chr_XXXX.<hash>.glb  = GLB，内部 uri='../textures/<hash>.bin'（带 .bin）
  textures/<hash>.bin

转换 = 下载主 GLB → 把 JSON chunk 里每个 buffer uri 追加 '.bin' → 重写 GLB → 存到 characters/；
      下载所有纹理到 textures/<hash>.bin（已存在则跳过）。

用法：
  python convert_new_characters.py [--ids chr_0037_minghe chr_0040_sweetpie] [--catalog /path/catalog-v8.json]
默认把两个新干员都转换。断点续跑：已存在且大小正确的文件会跳过。
"""
import sys, os, json, struct, subprocess, time, argparse

ROOT = os.path.dirname(os.path.abspath(__file__))
MIRROR = os.path.join(ROOT, "mirror")
BASE_HASH = "37a37a191b0bc238e4e2db4867069bae"
NEW_BASE = "https://assets.warfarin.wiki/studio/c0727135872664fd4c33eabd73c925dd"
REFERER = "https://studio.warfarin.wiki/"
CHAR_DIR = os.path.join(MIRROR, "assets.warfarin.wiki", "studio", BASE_HASH, "characters")
TEX_DIR = os.path.join(MIRROR, "assets.warfarin.wiki", "studio", BASE_HASH, "textures")
CATALOG = os.path.join(ROOT, "catalog-v8.json")   # 由脚本自动下载到项目根

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"


def fetch(url, out, expect=None, max_retry=4, timeout=240):
    """curl 下载，成功返回 True。expect=期望字节数（校验完整性）"""
    if os.path.exists(out) and os.path.getsize(out) > 0:
        if expect is None or os.path.getsize(out) == expect:
            return "skip"
        os.remove(out)   # 大小不符 → 重新下
    os.makedirs(os.path.dirname(out), exist_ok=True)
    for i in range(max_retry):
        r = subprocess.run(
            ["curl", "-s", "--fail", "--max-time", str(timeout),
             "-H", f"Referer: {REFERER}", "-H", f"User-Agent: {UA}",
             "-o", out + ".part", url],
            capture_output=True)
        ok = r.returncode == 0 and os.path.exists(out + ".part") and os.path.getsize(out + ".part") > 0
        if ok and expect is not None:
            got = os.path.getsize(out + ".part")
            # Cloudflare 404 页固定 28264 字节，绝不当成功
            if got != expect:
                ok = False
        if ok:
            os.replace(out + ".part", out)
            return "ok"
        if os.path.exists(out + ".part"):
            os.remove(out + ".part")
        time.sleep(1.5 * (i + 1))
    return "FAIL"


def patch_glb(src, dst):
    """把 GLB JSON chunk 里 '../textures/<hash>' 改成 '../textures/<hash>.bin'，并修正 chunk 长度/padding。"""
    b = open(src, "rb").read()
    if b[:4] != b"glTF":
        raise ValueError(f"{src} 不是 GLB（头={b[:16]!r}）")
    total = struct.unpack_from("<I", b, 8)[0]
    if total != len(b):
        raise ValueError(f"GLB 不完整: 声明 {total}, 实际 {len(b)}")
    off = 12
    chunks = []
    while off < len(b):
        clen, ctype = struct.unpack_from("<I4s", b, off)
        chunks.append((ctype, b[off + 8:off + 8 + clen]))
        off += 8 + clen
    jo = next(i for i, (t, _) in enumerate(chunks) if t == b"JSON")
    j = json.loads(chunks[jo][1].decode("utf-8"))
    n = 0
    for buf in j.get("buffers", []):
        u = buf.get("uri", "")
        if u.startswith("../textures/") and not u.endswith(".bin"):
            buf["uri"] = u + ".bin"
            n += 1
    if n == 0:
        print("  WARN: 没有需要补 .bin 的 texture uri（可能已转换过）")
    data = json.dumps(j, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    data += b" " * ((4 - len(data) % 4) % 4)   # GLB JSON chunk 必须 4 字节对齐
    chunks[jo] = (b"JSON", data)

    out = bytearray(b"glTF" + struct.pack("<II", 2, 0))
    for t, d in chunks:
        out += struct.pack("<I4s", len(d), t) + d
    struct.pack_into("<I", out, 8, len(out))
    open(dst, "wb").write(out)
    return n


def load_catalog():
    if not os.path.exists(CATALOG):
        print("下载 catalog-v8.json …")
        r = fetch(f"{NEW_BASE}/data/catalog-v8.json", CATALOG)
        if r == "FAIL":
            raise RuntimeError("无法下载 catalog-v8.json")
    return json.load(open(CATALOG, encoding="utf-8"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ids", nargs="+", default=["chr_0037_minghe", "chr_0040_sweetpie"])
    args = ap.parse_args()

    cat = load_catalog()
    os.makedirs(CHAR_DIR, exist_ok=True)
    os.makedirs(TEX_DIR, exist_ok=True)

    # 收集所有需要下载的纹理（去重）
    tex_expect = {}
    for cid in args.ids:
        m = cat["models"][cid]["model"]
        for k, sz in m["bytes"].items():
            if k != m["glb"]:
                tex_expect[k] = max(tex_expect.get(k, 0), sz)

    ok = skip = fail = 0
    print(f"=== 下载纹理 {len(tex_expect)} 个 ===")
    for i, (name, sz) in enumerate(sorted(tex_expect.items()), 1):
        r = fetch(f"{NEW_BASE}/textures/{name}", os.path.join(TEX_DIR, name), expect=sz)
        if r == "skip": skip += 1
        elif r == "ok": ok += 1
        else: fail += 1; print(f"  FAIL texture {name}")
        if i % 20 == 0 or i == len(tex_expect):
            print(f"  {i}/{len(tex_expect)} ok={ok} skip={skip} fail={fail}")

    print(f"=== 下载并转换模型 {len(args.ids)} 个 ===")
    face_dir = os.path.join(MIRROR, "assets.warfarin.wiki", "studio", BASE_HASH, "faces")
    os.makedirs(face_dir, exist_ok=True)
    for cid in args.ids:
        # face.json（源站新版在 data/<hash>.json → 本地 faces/<cid>.face.json）
        face_hash = cat["models"][cid].get("face")
        if face_hash:
            fr = fetch(f"{NEW_BASE}/data/{face_hash}",
                       os.path.join(face_dir, f"{cid}.face.json"))
            print(f"  face {cid}: {fr}")
        m = cat["models"][cid]["model"]
        glb = m["glb"]; expect = m["bytes"][glb]
        tmp = os.path.join(ROOT, "_tmp_" + glb)
        r = fetch(f"{NEW_BASE}/models/{glb}", tmp, expect=expect)
        if r == "FAIL":
            print(f"  FAIL model {cid}: 下载失败"); fail += 1; continue
        glb_hash = glb[:-4] if glb.endswith(".bin") else glb
        dst = os.path.join(CHAR_DIR, f"{cid}.{glb_hash}.glb")
        try:
            n = patch_glb(tmp, dst)
            print(f"  OK {cid} -> {os.path.basename(dst)}  patched {n} texture uris, {os.path.getsize(dst)} bytes")
        except Exception as e:
            print(f"  FAIL model {cid}: {e}"); fail += 1
        finally:
            if os.path.exists(tmp): os.remove(tmp)

    print(f"\nDONE: ok={ok} skip={skip} fail={fail}")
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
