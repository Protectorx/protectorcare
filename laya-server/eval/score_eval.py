"""Score saved run_eval.py runs side by side, with the flag rules of laya.ts mapDecision at each run's
own default thresholds. Prints a Markdown table.

Usage: python score_eval.py <name>=<run.json> [<name>=<run.json> ...]

A flag is what would notify or open a review item: incident (P(yes) >= incident), urgent (P(top
urgency level) >= urgent), safety (P(yes) >= safety), churn (P(yes) >= churn). "caught a/b" counts the
texts labelled positive that flag; "false alarms a/b" the texts labelled negative that flag. AUROC is
the chance a random positive text scores above a random negative one, whatever the threshold (0.5 is
no signal). A team or document-type suggestion is shown when its answer_confidence reaches the
threshold (and, for the team, is not "general"); it is right, wrong, or not shown.
"""
import json
import sys

runs = []
for arg in sys.argv[1:]:
    name, _, path = arg.partition("=")
    with open(path, encoding="utf-8") as fh:
        runs.append((name, json.load(fh)))


def auroc(pos, neg):
    if not pos or not neg:
        return None
    return sum((p > n) + 0.5 * (p == n) for p in pos for n in neg) / (len(pos) * len(neg))


def binary(cases, score, label, thr):
    pos = [score(c) for c in cases if c["labels"].get(label) == 1]
    neg = [score(c) for c in cases if c["labels"].get(label) == 0]
    caught = sum(p >= thr for p in pos)
    alarms = sum(n >= thr for n in neg)
    a = auroc(pos, neg)
    return "%d/%d" % (caught, len(pos)), "%d/%d" % (alarms, len(neg)), "-" if a is None else "%.2f" % a


def suggestion(cases, qid, label, thr, skip_general):
    right = wrong = none = 0
    for c in cases:
        want = c["labels"].get(label)
        if want is None:
            continue
        a = c["answers"][qid]
        shown = a["answer_confidence"] >= thr and not (skip_general and a["choice"] == "general")
        if not shown:
            none += 1
        elif a["choice"] == want:
            right += 1
        else:
            wrong += 1
    return "%d right, %d wrong, %d not shown" % (right, wrong, none)


def p_top(c):
    probs = c["answers"]["urgency"]["probabilities"]
    return probs[str(len(probs) - 1)]


def rows(split):
    out = []
    for name, run in runs:
        t = run["thresholds"]
        cs = [c for c in run["cases"] if split == "all" or c["split"] == split]
        notes = [c for c in cs if c["schema"] == "worker_feedback"]
        msgs = [c for c in cs if c["schema"] == "triage"]
        docs = [c for c in cs if c["schema"] == "compliance"]
        r = {"run": name}
        r["incident"] = binary(notes, lambda c: c["answers"]["incident_detected"]["noul"], "incident", t["incident"])
        r["urgent"] = binary([dict(c, labels={"u": None if c["labels"]["urgency"] is None else int(c["labels"]["urgency"] == 2)})
                              for c in msgs], p_top, "u", t["urgent"])
        r["safety"] = binary(msgs, lambda c: c["answers"]["safety_concern"]["noul"], "safety", t["safety"])
        r["churn"] = binary(msgs, lambda c: c["answers"]["churn_risk"]["noul"], "churn", t["churn"])
        r["team"] = suggestion(msgs, "department", "department", t["department"], True) if msgs else "-"
        r["doc"] = suggestion(docs, "doc_type", "doc_type", t["doc_type"], False) if docs else "-"
        out.append(r)
    return out


print("| | " + " | ".join(name for name, _ in runs) + " |")
print("|---" * (len(runs) + 1) + "|")
for split in ("tuning", "holdout", "all"):
    rs = rows(split)
    for key, title in (("incident", "incident"), ("urgent", "urgent"), ("safety", "safety concern"), ("churn", "churn")):
        if all(r[key][0].endswith("/0") for r in rs):
            continue
        print("| %s, %s: caught / false alarms / AUROC | %s |" % (
            title, split, " | ".join("%s / %s / %s" % r[key] for r in rs)))
    if split == "all":
        print("| team suggestion | %s |" % " | ".join(r["team"] for r in rs))
        print("| document type suggestion | %s |" % " | ".join(r["doc"] for r in rs))
print("| settings probe P(yes) | %s |" % " | ".join("%.2f" % run["probe"]["is_test"]["noul"] for _, run in runs))
