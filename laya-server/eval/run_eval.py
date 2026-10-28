"""Ask the platform's questions about the labelled texts in cases.py on the production serving path,
and save every answer. Score one or more saved runs with score_eval.py. Not part of the image.

Usage: python run_eval.py <laya-server dir> <weights dir> <questions.json> <model> <out.json>

Uses protectorcare_laya's own read_manifest / verify_weights / make_router (digest-checked, explicit
model, no auto-routing), offline, 4 threads. See README.md for the full before/after procedure.
"""
import json
import os
import sys
import time

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("TORCH_DISABLE_NATIVE_JIT", "1")

server_dir, weights_dir, questions_path, model, out_path = sys.argv[1:6]
sys.path.insert(0, server_dir)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import torch  # noqa: E402
import laya  # noqa: E402
import protectorcare_laya as pl  # noqa: E402
from cases import DOCUMENTS, MESSAGES, NOTES  # noqa: E402

torch.set_num_threads(4)

with open(questions_path, encoding="utf-8") as fh:
    Q = json.load(fh)

manifest = pl.read_manifest(weights_dir)
revisions = pl.verify_weights(weights_dir, manifest, [model])
router = pl.make_router([model], weights_dir, revisions, device="cpu",
                        digests={model: manifest["models"][model]["sha256"]})
router.preload([model])


def ask(text, questions):
    out = router.predict(text, questions, model=model)
    return json.loads(json.dumps(out.get("answers", out), default=float))


t0 = time.time()
cases = []
for split, text, incident in NOTES:
    cases.append({"schema": "worker_feedback", "split": split, "text": text, "labels": {"incident": incident},
                  "answers": ask(text, Q["schemas"]["worker_feedback"])})
for split, text, dept, urgency, safety, churn in MESSAGES:
    cases.append({"schema": "triage", "split": split, "text": text,
                  "labels": {"department": dept, "urgency": urgency, "safety": safety, "churn": churn},
                  "answers": ask(text, Q["schemas"]["triage"])})
for split, text, doc_type in DOCUMENTS:
    cases.append({"schema": "compliance", "split": split, "text": text, "labels": {"doc_type": doc_type},
                  "answers": ask(text, Q["schemas"]["compliance"])})
probe = ask(Q["probe"]["state"], Q["probe"]["questions"])

out = {
    "model": model, "revision": revisions[model], "laya": laya.__version__, "questions": questions_path,
    "thresholds": Q["thresholds"], "cases": cases, "probe": probe, "seconds": round(time.time() - t0, 1),
}
with open(out_path, "w", encoding="utf-8") as fh:
    json.dump(out, fh, indent=1)
print("wrote %s: %d cases on %s in %.0f s" % (out_path, len(cases), model, out["seconds"]))
