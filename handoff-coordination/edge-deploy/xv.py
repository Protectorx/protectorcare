import json, sys, os, subprocess, hashlib
# usage: xv.py <slug> <raw_tool_result_path>
BASE = "/tmp/claude-0/-home-claude/d01abe86-1c2b-5511-b2ef-c91e0be02a49/scratchpad/help/edge-deploy"
slug, raw = sys.argv[1], sys.argv[2]
with open(raw, encoding="utf-8") as f:
    outer = json.load(f)
if isinstance(outer, list):
    text = "".join(p["text"] for p in outer if p.get("type") == "text")
    d = json.loads(text)
else:
    d = outer
assert d["slug"] == slug, (d["slug"], slug)
manifest = json.load(open(os.path.join(BASE, "manifest.json")))[slug]["files"]
outdir = os.path.join(BASE, "verify", slug)
os.makedirs(outdir, exist_ok=True)
names = []
for fobj in d["files"]:
    name = fobj["name"]
    assert ".." not in name.split("/") and not name.startswith("/"), name
    p = os.path.join(outdir, name)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8", newline="") as g:
        g.write(fobj["content"])
    names.append(name)
print(f"{slug}: version={d['version']} status={d['status']} verify_jwt={d['verify_jwt']} updated_at={d['updated_at']} ezbr={d.get('ezbr_sha256')} entry={d.get('entrypoint_path')}")
print("  returned:", sorted(names))
missing = sorted(set(manifest) - set(names))
extra = sorted(set(names) - set(manifest))
differ = []
ident = []
for n in sorted(set(names) & set(manifest)):
    r = subprocess.run(["cmp", os.path.join(outdir, n), os.path.join(BASE, "src", n)], capture_output=True, text=True)
    if r.returncode == 0:
        ident.append(n)
    else:
        differ.append((n, r.stdout.strip() + r.stderr.strip()))
print(f"  identical={len(ident)}/{len(manifest)} missing={missing} extra={extra}")
for n, msg in differ:
    print("  DIFFER:", n, msg)
print("  RESULT:", "IDENTICAL" if not (missing or extra or differ) else "MISMATCH")
