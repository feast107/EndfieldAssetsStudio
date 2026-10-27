#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Fetch the 5 requested NPC models (GLB + face.json + shared textures) into the local mirror."""
import json, os, re, subprocess, sys, shutil

ROOT = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(ROOT)  # EndfieldAssetsCloned
MIRROR = os.path.join(PROJ, "mirror")
GLB_HASH = "37a37a191b0bc238e4e2db4867069bae"
AUX_HASH = "b277a370e4c4e6524b79c0cb67444a7f"
GLB_BASE = f"https://assets.warfarin.wiki/studio/{GLB_HASH}"
AUX_BASE = f"https://assets.warfarin.wiki/studio/{AUX_HASH}"
REFERER = "https://studio.warfarin.wiki/"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"

WANT = ['npc_deathgirl', 'npc_adaxier', 'npc_endminfunmasked', 'npc_endminmunmasked', 'npc_mon3ter']

raw = json.load(open(os.path.join(PROJ, 'glb_filenames.json')))
files = {}
for w in WANT:
    hit = [f for f in raw if f.startswith(w + '.')]
    if not hit:
        print(f"!! {w} NOT in source list"); sys.exit(1)
    files[w] = hit[0]

GLB_DIR = os.path.join(MIRROR, "assets.warfarin.wiki/studio", GLB_HASH, "characters")
FACE_DIR = os.path.join(MIRROR, "assets.warfarin.wiki/studio", AUX_HASH, "characters")
TEX_DIR = os.path.join(MIRROR, "assets.warfarin.wiki/studio", GLB_HASH, "textures")
os.makedirs(GLB_DIR, exist_ok=True)
os.makedirs(FACE_DIR, exist_ok=True)
os.makedirs(TEX_DIR, exist_ok=True)

def curl(local_path, url):
    if os.path.exists(local_path) and os.path.getsize(local_path) > 0:
        return "skip"
    os.makedirs(os.path.dirname(local_path), exist_ok=True)
    r = subprocess.run(
        ["curl", "-s", "--fail", "--max-time", "120",
         "-H", f"Referer: {REFERER}", "-H", f"User-Agent: {UA}",
         "-o", local_path, url],
        capture_output=True)
    if r.returncode == 0 and os.path.exists(local_path) and os.path.getsize(local_path) > 0:
        return f"ok:{os.path.getsize(local_path)}"
    if os.path.exists(local_path):
        try: os.remove(local_path)
        except Exception: pass
    return f"FAIL ({r.returncode})"

print("=== GLBs ===")
for w, fn in files.items():
    lp = os.path.join(GLB_DIR, fn)
    print(f"  {w:22s} {curl(lp, f'{GLB_BASE}/characters/{fn}')}")

print("=== face.json ===")
for w in WANT:
    lp = os.path.join(FACE_DIR, w + ".face.json")
    print(f"  {w:22s} {curl(lp, f'{AUX_BASE}/characters/{w}.face.json')}")

print("=== textures referenced by new GLBs ===")
tex = set()
for w, fn in files.items():
    data = open(os.path.join(GLB_DIR, fn), "rb").read().decode("latin1")
    for u in re.findall(r'"uri"\s*:\s*"(\.\./textures/[^"]+)"', data):
        tex.add(u.split("/")[-1])
print(f"  referenced textures: {len(tex)}")
missing = [t for t in tex if not os.path.exists(os.path.join(TEX_DIR, t))]
print(f"  already local     : {len(tex)-len(missing)}")
print(f"  to download       : {len(missing)}")
for t in sorted(missing):
    res = curl(os.path.join(TEX_DIR, t), f"{GLB_BASE}/textures/{t}")
    if res.startswith("FAIL"):
        print(f"    !! {t} {res}")
print("  texture fetch done")

# report sizes
print("\n=== summary ===")
for w, fn in files.items():
    p = os.path.join(GLB_DIR, fn)
    print(f"  {w:22s} {os.path.getsize(p)/1e6:.2f} MB  exists={os.path.exists(p)}")
print("ALL DONE")
