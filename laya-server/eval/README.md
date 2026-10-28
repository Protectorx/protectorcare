# Laya eval: does a question change, or a checkpoint change, make the flags better?

`parity/` answers "did a dependency bump change any answer?". This directory answers a different
question: **on care text, do the flags that notify managers fire when they should?** Run it before
changing anything in `LAYA_SCHEMAS`, the default thresholds, or the checkpoint, and put the
before/after table in the PR. Not part of the image (the Dockerfile copies named files only).

| File | What it is |
|---|---|
| `questions.json` | the platform's questions, settings probe and default thresholds, written from `supabase/functions/_shared/laya.ts` by `src/test/laya-eval-questions.test.ts`. CI fails if it is stale |
| `cases.py` | about 70 hand-labelled synthetic texts (no real people): shift notes for the incident question, family and worker messages for triage, document text for document type. `tuning` texts are the ones the October 2026 change was chosen on; `holdout` texts were written afterwards |
| `run_eval.py` | asks every question about every text through the launcher's own digest-checked router, offline, and saves the answers |
| `score_eval.py` | scores saved runs side by side with `mapDecision`'s rules at each run's default thresholds |

## Before/after for a change

```bash
# A venv with the image's pins (Dockerfile order) and both checkpoints, fetched once:
pip install "torch==<Dockerfile TORCH_VERSION>" --index-url https://download.pytorch.org/whl/cpu
pip install -r laya-server/requirements.txt && pip install --no-deps --require-hashes -r laya-server/laya-pin.txt
LAYA_SERVED_MODELS=english,multilingual LAYA_WEIGHTS_DIR=/tmp/laya-w python laya-server/fetch_weights.py

# "before": the questions on main
git show origin/main:laya-server/eval/questions.json > /tmp/before-questions.json
python laya-server/eval/run_eval.py laya-server /tmp/laya-w /tmp/before-questions.json english /tmp/before.json

# "after": change laya.ts, then rewrite questions.json from it
npx vitest run src/test/laya-eval-questions.test.ts -u
python laya-server/eval/run_eval.py laya-server /tmp/laya-w laya-server/eval/questions.json english /tmp/after.json

python laya-server/eval/score_eval.py before=/tmp/before.json after=/tmp/after.json
```

On Windows, a venv under a long path fails to import torch ("filename or extension is too long"):
map the folder to a drive letter first (`subst L: <folder>`).

## Reading the result

* **caught / false alarms** are at the default thresholds, which is what a tenant gets. **AUROC** is
  the chance a random positive text scores above a random negative one, whatever the threshold (0.5
  is no signal). A change that lifts AUROC but not "caught" means the model ranks better but its
  "yes" sits below the threshold.
* Compare `holdout` with `tuning`. A change that only helps `tuning` has been fitted to these
  sentences, not to care text. Wording effects differ by checkpoint: in October 2026 the A/B option
  names helped `incident_detected` and hurt `safety_concern` on english.
* A few dozen synthetic texts show large effects, not small ones. The evidence that settles
  thresholds is the shadow period on real notes (docs/laya-hosting.md §7), not this set.
* Add texts when you find a miss in real use (de-identified and rewritten, never pasted), and label
  them before you run them.
