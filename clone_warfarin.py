#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Warfarin Studio (studio.warfarin.wiki) cloner.

Reverse-engineered asset layout (REA + manual analysis):
  Front-end : SvelteKit SPA at https://studio.warfarin.wiki/
              assets under /_app/immutable/...
  Model CDN : https://assets.warfarin.wiki/studio/<hash>/<category>/<file>
              two version hashes in use:
                - 37a37a191b0bc238e4e2db4867069bae  (GLBs + textures)
                - b277a370e4c4e6524b79c0cb67444a7f  (clips/audio/deco/names/face.json)
  Icon CDN  : https://static.warfarin.wiki/v4/...  (charicons etc.)
  Hotlink   : all asset.warfarin.wiki requests need Referer: https://studio.warfarin.wiki/

  Model GLBs:
    characters/ : chr_* , eny_* , npc_*  (all in one map, served from characters/)
    weapons/    : wpn_* , weapon_*
    stage/       : stage/wiki.glb (+ wiki.json)
  Each GLB is glTF with external textures at ../textures/<hash>.bin
    -> resolved to <base>/textures/<hash>.bin (shared across models).
  Per-model auxiliary data (base b277a370...):
    clips/<id>/index.json (+ clip files)
    audio/<id>/index.json  (+ audio files)
    characters/<id>.face.json
    names/<id>.json
  Icons: static.warfarin.wiki/v4/charicon/icon_<id>.webp

Run:  python3 clone_warfarin.py
Resume-safe: existing files are skipped (size-checked).
"""
import json, os, re, sys, time, subprocess
from collections import defaultdict

try:
    sys.stdout.reconfigure(line_buffering=True)
except Exception:
    pass

ROOT = os.path.dirname(os.path.abspath(__file__))
MIRROR = os.path.join(ROOT, "mirror")
GLB_BASE_HASH = "37a37a191b0bc238e4e2db4867069bae"
AUX_BASE_HASH  = "b277a370e4c4e6524b79c0cb67444a7f"
GLB_BASE  = f"https://assets.warfarin.wiki/studio/{GLB_BASE_HASH}"
AUX_BASE  = f"https://assets.warfarin.wiki/studio/{AUX_BASE_HASH}"
STATIC_BASE = "https://static.warfarin.wiki/v4"
REFERER = "https://studio.warfarin.wiki/"

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"

def fetch_to(local_rel, url, max_retry=4, timeout=60):
    """Download via curl (urllib is unreliable through the sandbox proxy)."""
    p = os.path.join(MIRROR, local_rel)
    if os.path.exists(p) and os.path.getsize(p) > 0:
        return "skip"
    os.makedirs(os.path.dirname(p), exist_ok=True)
    for attempt in range(max_retry):
        try:
            r = subprocess.run(
                ["curl", "-s", "--fail", "--max-time", str(timeout),
                 "-H", f"Referer: {REFERER}",
                 "-H", f"User-Agent: {UA}",
                 "-o", p, url],
                check=False, capture_output=True)
            if r.returncode == 0 and os.path.exists(p) and os.path.getsize(p) > 0:
                return f"ok:{os.path.getsize(p)}"
            # remove partial / error body
            if os.path.exists(p):
                os.remove(p)
        except Exception:
            if os.path.exists(p):
                try: os.remove(p)
                except Exception: pass
        time.sleep(1.0 * (attempt + 1))
    return "FAIL"

# ---- GLB list ----
glbs = json.load(open(os.path.join(ROOT, "glb_filenames.json")))
# Scope (user): only characters (chr_) and weapons (wpn_/weapon_).
# Skip enemies (eny_), npc (npc_), stage.
INCLUDE = ("chr_", "wpn_", "weapon_")
glbs = [g for g in glbs if g.split(".")[0].split("/")[-1].startswith(INCLUDE)]
print(f"filtered GLB list to scope (chr_/wpn_/weapon_): {len(glbs)} files")
ids = []
tasks = []  # (local_rel, url)
for g in glbs:
    if "/" in g:
        folder, fname = g.rsplit("/", 1)
    else:
        fname = g
        idp = g.split(".")[0]
        if idp.startswith(("chr_", "eny_", "npc_")):
            folder = "characters"
        elif idp.startswith(("wpn_", "weapon_")):
            folder = "weapons"
        else:
            folder = "misc"
    local_rel = f"assets.warfarin.wiki/studio/{GLB_BASE_HASH}/{folder}/{fname}"
    url = f"{GLB_BASE}/{folder}/{fname}"
    tasks.append((local_rel, url))
    ids.append(fname.split(".")[0])

ids = sorted(set(ids))
print(f"GLB tasks: {len(tasks)} ; unique model ids: {len(ids)}")

# ---- textures discovered from already-downloaded GLBs ----
texture_hashes = set()

def extract_textures(glb_path):
    try:
        d = open(glb_path, "rb").read().decode("latin1")
    except Exception:
        return
    for u in re.findall(r'"uri"\s*:\s*"(\.\./textures/[^"]+)"', d):
        h = u.split("/")[-1]
        if h:
            texture_hashes.add(h)

# ---- auxiliary per id ----
aux_tasks = []
for i in ids:
    # clips
    aux_tasks.append((f"assets.warfarin.wiki/studio/{AUX_BASE_HASH}/clips/{i}/index.json",
                      f"{AUX_BASE}/clips/{i}/index.json"))
    # audio
    aux_tasks.append((f"assets.warfarin.wiki/studio/{AUX_BASE_HASH}/audio/{i}/index.json",
                      f"{AUX_BASE}/audio/{i}/index.json"))
    # face
    aux_tasks.append((f"assets.warfarin.wiki/studio/{AUX_BASE_HASH}/characters/{i}.face.json",
                      f"{AUX_BASE}/characters/{i}.face.json"))
    # icon (only for characters/npc)
    if i.startswith(("chr_", "npc_")):
        aux_tasks.append((f"static.warfarin.wiki/v4/charicon/icon_{i}.webp",
                          f"{STATIC_BASE}/charicon/icon_{i}.webp"))

print(f"aux tasks: {len(aux_tasks)}")

# ---- front-end mirror (best-effort) ----
fe_tasks = []
# index.html already downloaded
fe_tasks.append(("studio.warfarin.wiki/index.html", "https://studio.warfarin.wiki/"))
for f in ["favicon.ico", "favicon-32x32.png", "apple-touch-icon.png", "site.webmanifest",
          "icon-512.png", "_app/version.json"]:
    fe_tasks.append((f"studio.warfarin.wiki/{f}", f"https://studio.warfarin.wiki/{f}"))
# copy already-downloaded _app immutable tree
import shutil
src_app = os.path.join(ROOT, "_app")
if os.path.isdir(src_app):
    dst_app = os.path.join(MIRROR, "studio.warfarin.wiki", "_app")
    shutil.copytree(src_app, dst_app, dirs_exist_ok=True)
    print("copied _app tree")

# ---- run ----
def run_tasks(tasks, label, extract_glb=False):
    ok = skip = fail = 0
    for idx, (rel, url) in enumerate(tasks, 1):
        r = fetch_to(rel, url)
        if r.startswith("ok"): ok += 1
        elif r == "skip": skip += 1
        else:
            fail += 1
            print(f"  [{label}] FAIL {url}")
        if extract_glb and rel.endswith(".glb"):
            extract_textures(os.path.join(MIRROR, rel))
        if idx % 25 == 0:
            print(f"  [{label}] {idx}/{len(tasks)} ok={ok} skip={skip} fail={fail}")
    print(f"[{label}] done: ok={ok} skip={skip} fail={fail}")
    return fail

print("== front-end ==")
run_tasks(fe_tasks, "frontend")
print("== GLBs ==")
f1 = run_tasks(tasks, "glb", extract_glb=True)
# add texture tasks
tex_tasks = [(f"assets.warfarin.wiki/studio/{GLB_BASE_HASH}/textures/{h}",
              f"{GLB_BASE}/textures/{h}") for h in sorted(texture_hashes)]
print(f"texture tasks: {len(tex_tasks)}")
print("== textures ==")
f2 = run_tasks(tex_tasks, "texture")
print("== auxiliary ==")
f3 = run_tasks(aux_tasks, "aux")

# note: clip/audio index.json reference further files; second pass to fetch referenced files
def second_pass_aux():
    more = []
    for root, _, files in os.walk(os.path.join(MIRROR, "assets.warfarin.wiki", "studio", AUX_BASE_HASH)):
        for fn in files:
            if fn.endswith(".json"):
                p = os.path.join(root, fn)
                try:
                    j = json.load(open(p))
                except Exception:
                    continue
                # gather string fields that look like clip/audio file names
                def walk(o):
                    if isinstance(o, dict):
                        for v in o.values(): walk(v)
                    elif isinstance(o, list):
                        for v in o: walk(v)
                    elif isinstance(o, str):
                        if re.match(r'^[a-z0-9_]+\.(glb|json|mp3|ogg|wav|ktx2|webp|png|bin)$', o):
                            refs.add(o)
                refs = set()
                walk(j)
                # map ref to local/remote: clips/<id>/<ref> or audio/<id>/<ref>
                relprefix = os.path.relpath(root, os.path.join(MIRROR, "assets.warfarin.wiki", "studio", AUX_BASE_HASH))
                for ref in refs:
                    more.append((f"assets.warfarin.wiki/studio/{AUX_BASE_HASH}/{relprefix}/{ref}",
                                 f"{AUX_BASE}/{relprefix}/{ref}"))
    if more:
        print(f"second-pass aux file tasks: {len(more)}")
        run_tasks(more, "aux2")

print("== auxiliary referenced files ==")
second_pass_aux()
print("ALL DONE")
