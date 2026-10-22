"""Build-time only: download the Laya checkpoints this image serves, at a pinned Hugging Face revision,
into /opt/laya/weights/<model>/, and write MANIFEST.json with each file's SHA-256.

The running server never downloads anything (protectorcare_laya.py sets HF_HUB_OFFLINE=1 and refuses
to start if a file does not match this manifest). Rebuilding is the only way to change the weights.

Args (environment, set as Docker build args):
  LAYA_SERVED_MODELS      comma list from {multilingual, english}; default "multilingual"
  LAYA_WEIGHTS_REVISION   commit SHA of the convaiinnovations/laya bundle repo; default is the SHA laya
                          0.3.21 lists as reviewed (laya/revisions.py PINNED_REVISIONS)
  LAYA_EXPECTED_SHA256    optional JSON {model: {relpath: sha256}} from a previous, reviewed build;
                          the build fails if anything differs (use it for every rebuild after the first)
  LAYA_WEIGHTS_DIR        default /opt/laya/weights
"""
import hashlib
import json
import os
import shutil
import sys

BUNDLE_REPO = "convaiinnovations/laya"
# laya 0.3.21 laya/revisions.py PINNED_REVISIONS["convaiinnovations/laya"].
REVIEWED_BUNDLE_REVISION = "55cf4c4ebb4ebe31b2550e8bdf3bd21b99753851"
SUBFOLDER = {"english": None, "multilingual": "multilingual"}
PATTERNS = ("rl_agent_config.json", "model.safetensors", "tokenizer/*", "encoder/*")


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    from huggingface_hub import snapshot_download

    models = [m.strip().lower() for m in os.environ.get("LAYA_SERVED_MODELS", "multilingual").split(",") if m.strip()]
    bad = [m for m in models if m not in SUBFOLDER]
    if not models or bad:
        sys.exit("fetch_weights: unsupported LAYA_SERVED_MODELS %r" % bad)
    revision = os.environ.get("LAYA_WEIGHTS_REVISION", "").strip() or REVIEWED_BUNDLE_REVISION
    if len(revision) != 40 or any(c not in "0123456789abcdef" for c in revision):
        sys.exit("fetch_weights: LAYA_WEIGHTS_REVISION must be a full 40-character commit SHA, not a branch or tag")
    out = os.environ.get("LAYA_WEIGHTS_DIR", "/opt/laya/weights")
    expected = json.loads(os.environ.get("LAYA_EXPECTED_SHA256", "") or "{}")

    manifest = {"repo": BUNDLE_REPO, "revision": revision, "models": {}}
    for name in models:
        sub = SUBFOLDER[name]
        prefix = sub + "/" if sub else ""
        snap = snapshot_download(BUNDLE_REPO, revision=revision, allow_patterns=[prefix + p for p in PATTERNS])
        src = os.path.join(snap, sub) if sub else snap
        if not os.path.isfile(os.path.join(src, "rl_agent_config.json")):
            sys.exit("fetch_weights: %s@%s has no %s checkpoint (rl_agent_config.json missing)" % (BUNDLE_REPO, revision, name))
        dst = os.path.join(out, name)
        if os.path.exists(dst):
            shutil.rmtree(dst)
        os.makedirs(dst)
        copied = []
        for root, _dirs, files in os.walk(src):
            rel_root = os.path.relpath(root, src)
            # The english checkpoint is the repo root; never copy the sibling checkpoints' folders.
            if sub is None and rel_root.split(os.sep)[0] in ("multilingual", "typed-decisions"):
                continue
            for fn in files:
                rel = os.path.normpath(os.path.join(rel_root, fn)).replace(os.sep, "/")
                if not (rel in PATTERNS or rel.startswith(("tokenizer/", "encoder/"))):
                    continue
                target = os.path.join(dst, rel)
                os.makedirs(os.path.dirname(target), exist_ok=True)
                shutil.copyfile(os.path.realpath(os.path.join(root, fn)), target)
                copied.append(rel)
        # laya rewrites tokenizer/tokenizer_config.json on load when it needs normalising (the mmBERT
        # tokenizer's list-shaped extra_special_tokens). Do that here, before hashing, so the read-only
        # runtime copy never needs a write and its digest stays stable.
        from laya.agent import _fix_tokenizer_config  # pinned laya 0.3.21; private helper, same code path as Agent()
        _fix_tokenizer_config(dst)
        digests = {rel: sha256(os.path.join(dst, rel)) for rel in sorted(copied)}
        if "model.safetensors" not in digests:
            sys.exit("fetch_weights: %s has no model.safetensors" % name)
        want = expected.get(name)
        if want is not None and want != digests:
            changed = sorted(k for k in set(want) | set(digests) if want.get(k) != digests.get(k))
            sys.exit("fetch_weights: %s differs from LAYA_EXPECTED_SHA256 in %s; refusing to build" % (name, changed))
        manifest["models"][name] = {"subfolder": sub, "revision": revision, "sha256": digests}
        print("fetch_weights: %s -> %s (%d files, model.safetensors %s)" % (name, dst, len(digests), digests["model.safetensors"]))

    with open(os.path.join(out, "MANIFEST.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=2, sort_keys=True)
    # Printed so the build log is the record to copy into LAYA_EXPECTED_SHA256 for the next build.
    print("LAYA_EXPECTED_SHA256=" + json.dumps({m: manifest["models"][m]["sha256"] for m in models}, sort_keys=True))


if __name__ == "__main__":
    main()
