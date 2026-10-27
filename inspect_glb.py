import sys, json, struct

def parse_glb(path):
    with open(path, "rb") as f:
        magic, ver, length = struct.unpack("<4sII", f.read(12))
        assert magic == b"glTF", f"not glb: {magic}"
        chunks = []
        while True:
            hdr = f.read(8)
            if len(hdr) < 8:
                break
            clen, ctype = struct.unpack("<II", hdr)
            data = f.read(clen)
            chunks.append((ctype, data))
    json_chunk = None
    for ctype, data in chunks:
        if ctype == 0x4E4F534A:  # JSON
            json_chunk = data
    assert json_chunk is not None
    return json.loads(json_chunk.decode("utf-8"))

def summarize(g):
    out = {}
    out["asset"] = g.get("asset", {})
    out["scenes"] = len(g.get("scenes", []))
    out["nodes"] = len(g.get("nodes", []))
    out["meshes"] = len(g.get("meshes", []))
    out["skins"] = len(g.get("skins", []))
    out["animations"] = len(g.get("animations", []))
    out["materials"] = len(g.get("materials", []))
    out["textures"] = len(g.get("textures", []))
    out["images"] = len(g.get("images", []))
    out["accessors"] = len(g.get("accessors", []))

    # mesh primitive attributes
    attr_set = set()
    has_skin_attrs = False
    has_morph = False
    has_weights_anim = False
    if "meshes" in g:
        for m in g["meshes"]:
            for p in m.get("primitives", []):
                for a in p.get("attributes", {}):
                    attr_set.add(a)
                if "JOINTS_0" in p.get("attributes", {}) or "WEIGHTS_0" in p.get("attributes", {}):
                    has_skin_attrs = True
                if "targets" in p:
                    has_morph = True
    out["mesh_attributes"] = sorted(attr_set)
    out["has_skin_vertex_attrs(JOINTS_0/WEIGHTS_0)"] = has_skin_attrs
    out["has_morph_targets"] = has_morph

    # skins detail
    if "skins" in g:
        joints = set()
        for s in g["skins"]:
            joints.update(s.get("joints", []))
        out["skin_joint_count"] = len(joints)

    # animation channels
    anim_paths = {}
    anim_targets_nodes = set()
    if "animations" in g:
        for a in g["animations"]:
            for ch in a.get("channels", []):
                p = ch.get("target", {}).get("path")
                anim_paths[p] = anim_paths.get(p, 0) + 1
                anim_targets_nodes.add(ch.get("target", {}).get("node"))
        out["animation_channel_paths"] = anim_paths
        out["animation_target_node_count"] = len(anim_targets_nodes)
        # sample animation names
        names = [a.get("name") for a in g["animations"][:20]]
        out["sample_animation_names"] = names
    # check if mesh weights accessor exists (morph weight animation)
    return out

if __name__ == "__main__":
    path = sys.argv[1]
    g = parse_glb(path)
    print(json.dumps(summarize(g), indent=2, ensure_ascii=False))
