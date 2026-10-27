#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Second-pass: fetch the actual clip/audio files referenced inside the
already-downloaded character index.json files. Weapons have no clips/audio
(their index.json 404'd), so this is character-only by construction.

404 (file does not exist on server) is treated as a normal skip, NOT a
retried failure -- otherwise we waste minutes sleeping on benign 404s.
"""
import json, os, re, subprocess, sys, time
from collections import defaultdict

try:
    sys.stdout.reconfigure(line_buffering=True)
except Exception:
    pass

ROOT = os.path.dirname(os.path.abspath(__file__))
MIRROR = os.path.join(ROOT, "mirror")
AUX_BASE_HASH = "b277a370e4c4e6524b79c0cb67444a7f"
AUX_BASE = f"https://assets.warfarin.wiki/studio/{AUX_BASE_HASH}"
REFERER = "https://studio.warfarin.wiki/"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"

# scope: only character ids (chr_). weapons have no clips/audio.
INCLUDE = ("chr_",)

FILE_RE = re.compile(r'^[a-z0-9_]+\.(glb|json|mp3|ogg|wav|ktx2|webp|png|bin)$')

def fetch(local_rel, url):
    p = os.path.join(MIRROR, local_rel)
    if os.path.exists(p) and os.path.getsize(p) > 0:
        return "skip"
    os.makedirs(os.path.dirname(p), exist_ok=True)
    r = subprocess.run(
        ["curl", "-s", "--fail", "--max-time", "60",
         "-H", f"Referer: {REFERER}", "-H", f"User-Agent: {UA}",
         "-o", p, url],
        check=False, capture_output=True)
    if r.returncode == 0 and os.path.exists(p) and os.path.getsize(p) > 0:
        return f"ok:{os.path.getsize(p)}"
    if os.path.exists(p):
        os.remove(p)
    # 404 / 22 = "not present on server" -> skip silently (benign)
    if r.returncode == 22:
        return "absent"
    return f"FAIL({r.returncode})"

# 1) collect referenced files from existing index.json
aux_root = os.path.join(MIRROR, "assets.warfarin.wiki", "studio", AUX_BASE_HASH)
tasks = []
seen = set()
for root, _, files in os.walk(aux_root):
    for fn in files:
        if not fn.endswith(".json"):
            continue
        p = os.path.join(root, fn)
        try:
            j = json.load(open(p, encoding="utf-8"))
        except Exception:
            continue
        refs = set()
        def walk(o):
            if isinstance(o, dict):
                for v in o.values(): walk(v)
            elif isinstance(o, list):
                for v in o: walk(v)
            elif isinstance(o, str):
                if FILE_RE.match(o):
                    refs.add(o)
        walk(j)
        if not refs:
            continue
        relprefix = os.path.relpath(root, aux_root)
        # only character scopes
        idpart = relprefix.split(os.sep)[-1] if relprefix != "." else ""
        if not any(idpart.startswith(px) for px in INCLUDE):
            # still allow if any referenced ref belongs to character; simple guard:
            pass
        for ref in refs:
            key = (relprefix, ref)
            if key in seen:
                continue
            seen.add(key)
            tasks.append((f"assets.warfarin.wiki/studio/{AUX_BASE_HASH}/{relprefix}/{ref}",
                          f"{AUX_BASE}/{relprefix}/{ref}"))

print(f"second-pass tasks: {len(tasks)}")
ok = skip = absent = fail = 0
for idx, (rel, url) in enumerate(tasks, 1):
    r = fetch(rel, url)
    if r.startswith("ok"): ok += 1
    elif r == "skip": skip += 1
    elif r == "absent": absent += 1
    else:
        fail += 1
        print(f"  FAIL {url} -> {r}")
    if idx % 25 == 0:
        print(f"  {idx}/{len(tasks)} ok={ok} skip={skip} absent={absent} fail={fail}")
print(f"DONE: ok={ok} skip={skip} absent={absent} fail={fail}")
