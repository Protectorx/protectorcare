"""Compare two run_parity.py outputs: every non-numeric leaf must match exactly; numeric leaves are
reported by max absolute difference. Also reports run-to-run noise within each file.

Usage: python compare.py <old.json> <new.json>     (exit 1 if anything differs; see run_parity.py)
"""
import json
import sys


def leaves(x, path=""):
    if isinstance(x, dict):
        for k in sorted(x):
            yield from leaves(x[k], path + "/" + k)
    elif isinstance(x, list):
        for i, v in enumerate(x):
            yield from leaves(v, "%s[%d]" % (path, i))
    else:
        yield path, x


def diff(a, b):
    la, lb = dict(leaves(a)), dict(leaves(b))
    mismatched, max_num, worst = [], 0.0, None
    for p in sorted(set(la) | set(lb)):
        va, vb = la.get(p, "<missing>"), lb.get(p, "<missing>")
        num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
        if num(va) and num(vb):
            d = abs(float(va) - float(vb))
            if d > max_num:
                max_num, worst = d, p
        elif va != vb:
            mismatched.append((p, va, vb))
    return mismatched, max_num, worst


old, new = (json.load(open(p, encoding="utf-8")) for p in sys.argv[1:3])
print("old:", old["versions"])
print("new:", new["versions"])

noise = max(diff(r["runs"][0], r["runs"][1])[1] for f in (old, new) for r in f["results"])
print("run-to-run max |diff| within a version: %.3g" % noise)

overall, any_mismatch = 0.0, False
for ro, rn in zip(old["results"], new["results"]):
    assert ro["text"] == rn["text"]
    mism, mx, worst = diff(ro["runs"][0], rn["runs"][0])
    overall = max(overall, mx)
    flag = "OK " if not mism else "DIFF"
    any_mismatch |= bool(mism)
    print("%s case %2d %-16s max |diff| %.3g  (%s)" % (flag, ro["case"], ro["schema"], mx, worst))
    for p, va, vb in mism[:8]:
        print("      %s: %r -> %r" % (p, va, vb))
print("overall max |diff| old vs new: %.3g; non-numeric mismatches: %s" % (overall, "YES" if any_mismatch else "none"))
sys.exit(1 if any_mismatch or overall > 0 else 0)
