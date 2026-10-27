import json, glob, os, re

# 用相对/派生路径，避免托管 Python 不认 /d/... POSIX 路径的问题
HERE = os.path.dirname(os.path.abspath(__file__))
BASE = os.path.join(HERE, "mirror", "assets.warfarin.wiki", "studio",
                    "37a37a191b0bc238e4e2db4867069bae")

assert os.path.isdir(BASE), f"BASE 不存在: {BASE}"

PREFIX_RULES = [
    # (prefix, group, folder-for-path, use_optimized)
    ("chr_", "干员 / Operators", "characters", True),
    ("npc_", "NPC / 剧情NPC", "characters", False),   # NPC 未做 optimize，直接指向 characters/
    ("eny_", "敌人 / Enemies", "characters", False),
    ("wpn_", "武器 / Weapons", "weapons", True),
    ("weapon_", "武器 / Weapons", "weapons", True),
]

out = []
for sub in ["characters", "weapons"]:
    for p in sorted(glob.glob(os.path.join(BASE, sub, "*.glb"))):
        fn = os.path.basename(p)
        base = fn[:-4]
        m = re.match(r"^(.*?)\.([a-f0-9]{8,})$", base)
        label = m.group(1) if m else base

        group, folder, use_opt = None, sub, True
        for pref, g, fld, opt in PREFIX_RULES:
            if label.startswith(pref):
                group, folder, use_opt = g, fld, opt
                break
        if group is None:
            group = "干员 / Operators" if sub == "characters" else "武器 / Weapons"

        path = f"{'optimized/' if use_opt else ''}{folder}/{fn}"
        out.append({"label": label, "path": path, "group": group})

# 只保留目标文件确实存在的条目（optimized 缺失时自动降级到原始 characters/）
def resolve_path(x):
    p = x["path"]
    if os.path.exists(os.path.join(BASE, p)):
        return p
    # 降级：去掉 optimized/ 前缀
    if p.startswith("optimized/"):
        alt = p[len("optimized/"):]
        if os.path.exists(os.path.join(BASE, alt)):
            return alt
    return None

ok = []
for x in out:
    rp = resolve_path(x)
    if rp:
        x["path"] = rp
        ok.append(x)

assert ok, "没有找到任何可用的单文件 GLB"

with open(os.path.join(BASE, "models_opt.json"), "w", encoding="utf-8") as f:
    json.dump(ok, f, ensure_ascii=False, indent=1)

# ---- 校验 ----
d = json.load(open(os.path.join(BASE, "models_opt.json"), encoding="utf-8"))
import collections
print("BASE:", BASE)
print("written entries:", len(d))
print("groups:", dict(collections.Counter(x["group"] for x in d)))
print("first:", d[0])
print("last:", d[-1])
print("npc entries:", [x for x in d if x["group"].startswith("NPC")])
missing = [x["path"] for x in d if not os.path.exists(os.path.join(BASE, x["path"]))]
print("missing targets:", missing if missing else "none")
print("size(bytes):", os.path.getsize(os.path.join(BASE, "models_opt.json")))
