"""ProtectorCare launcher for laya-serve (laya==0.3.21, Apache-2.0, Convai Innovations).

This file is ProtectorCare's own code. It does not modify Laya: it builds Laya's stock FastAPI app
(`laya.serve.create_app`) around a Router that is locked down for a health-data deployment, and adds
two guards in front of it. The supabase/functions/_shared/laya.ts client talks to it.

Why a launcher instead of plain `laya-serve`:
  1. Only the checkpoints baked into the image are served. Stock laya-serve lets a request name any
     checkpoint (or auto-route English text) and then downloads and loads it on the fly: a 7-10 s
     stall, a memory spike, and an outbound call to Hugging Face from a box that holds participant
     text. Here a request must name a served model explicitly; anything else is a 422.
  2. The weights are loaded from local directories written at image build time, at a pinned Hugging
     Face revision, and their SHA-256 digests are checked against the build manifest before any weight
     is parsed. HF_HUB_OFFLINE=1 is set, so the running server makes no outbound calls at all.
  3. Every route needs the bearer key, GET /health included (stock laya-serve leaves /health open, and
     it reports the loaded checkpoints, revisions and device). GET /livez is the one open route: a
     content-free probe for the container healthcheck and load balancer.
  4. FastAPI's /docs, /redoc and /openapi.json are switched off.
  5. It refuses to start without LAYA_API_KEY unless LAYA_ALLOW_NO_KEY=1 (local development only).

Environment:
  LAYA_API_KEY_FILE / LAYA_API_KEY   bearer key, at least 32 characters (required; the file form is preferred)
  LAYA_SERVED_MODELS                 comma list from {multilingual, english}; default "multilingual"
  LAYA_WEIGHTS_DIR                   default /opt/laya/weights (one subdirectory per model + MANIFEST.json)
  LAYA_HOST / LAYA_PORT              default 0.0.0.0 / 8000
  LAYA_THREADS / OMP_NUM_THREADS     set to the physical core count (Laya BENCHMARKS.md "threads")
  LAYA_MAX_CONCURRENT                admission bound (stock default 16; excess requests get 503)
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import sys
from typing import Any, Dict, List, Optional

LAYA_VERSION = "0.3.21"
ALLOWED_MODELS = ("multilingual", "english")
DEFAULT_WEIGHTS_DIR = "/opt/laya/weights"


def _die(msg: str) -> "None":
    sys.stderr.write("protectorcare-laya: " + msg + "\n")
    raise SystemExit(2)


def served_models(raw: Optional[str] = None) -> List[str]:
    raw = os.environ.get("LAYA_SERVED_MODELS", "multilingual") if raw is None else raw
    names = [x.strip().lower() for x in raw.split(",") if x.strip()]
    if not names:
        _die("LAYA_SERVED_MODELS is empty")
    bad = [n for n in names if n not in ALLOWED_MODELS]
    if bad:
        _die("LAYA_SERVED_MODELS has unsupported model(s) %s; use %s" % (bad, ", ".join(ALLOWED_MODELS)))
    return list(dict.fromkeys(names))


def read_manifest(weights_dir: str) -> Dict[str, Any]:
    path = os.path.join(weights_dir, "MANIFEST.json")
    try:
        with open(path, encoding="utf-8") as fh:
            manifest = json.load(fh)
    except (OSError, ValueError) as exc:
        _die("cannot read %s (%s); build the image with fetch_weights.py" % (path, type(exc).__name__))
    if not isinstance(manifest, dict) or not isinstance(manifest.get("models"), dict):
        _die("%s is not a weights manifest" % path)
    return manifest


def verify_weights(weights_dir: str, manifest: Dict[str, Any], models: List[str]) -> Dict[str, str]:
    """Check every file the manifest lists for each served model. Returns {model: revision}."""
    revisions: Dict[str, str] = {}
    for name in models:
        entry = manifest["models"].get(name)
        if not isinstance(entry, dict) or not isinstance(entry.get("sha256"), dict) or not entry["sha256"]:
            _die("model %r is not in the weights manifest; rebuild with LAYA_SERVED_MODELS including it" % name)
        model_dir = os.path.join(weights_dir, name)
        for rel, want in sorted(entry["sha256"].items()):
            rel_norm = str(rel).replace("\\", "/")
            if rel_norm.startswith("/") or ".." in rel_norm.split("/"):
                _die("unsafe path in manifest: %r" % rel)
            path = os.path.join(model_dir, rel_norm)
            digest = hashlib.sha256()
            try:
                with open(path, "rb") as fh:
                    for chunk in iter(lambda: fh.read(1 << 20), b""):
                        digest.update(chunk)
            except OSError:
                _die("weights file missing: %s/%s" % (name, rel_norm))
            if not hmac.compare_digest(digest.hexdigest(), str(want).lower()):
                _die("SHA-256 mismatch for %s/%s; refusing to load" % (name, rel_norm))
        revisions[name] = str(entry.get("revision") or "")
    return revisions


def make_router(models: List[str], weights_dir: str, revisions: Dict[str, str], device: Optional[str] = None,
                digests: Optional[Dict[str, Dict[str, str]]] = None):
    """A Laya Router that serves only `models`, from local directories, and never auto-routes.
    `digests` ({model: {relpath: sha256}}) makes Laya itself re-check each file before parsing it."""
    from laya.router import Router, normalise_name

    served = list(models)

    class PinnedRouter(Router):
        def load(self, name: str):
            key = normalise_name(name)
            if key not in served:
                # ValueError -> laya-serve answers 422 with this message (safe: names no paths).
                raise ValueError("model %r is not served by this deployment (served: %s)" % (key, ", ".join(served)))
            return super().load(key)

        def predict(self, state, questions, model=None, **kwargs):
            if model is None:
                # laya-serve maps a missing or unrecognised `model` to None (auto-route). Auto-routing
                # could pick a checkpoint that is not served, so it is refused instead.
                raise ValueError("send an explicit 'model' (one of: %s); this deployment does not auto-route" % ", ".join(served))
            return super().predict(state, questions, model=model, **kwargs)

        @property
        def loaded_revisions(self) -> Dict[str, Optional[str]]:
            # Local directories carry no Hub snapshot; report the revision the image was built from.
            return {n: (revisions.get(n) or None) for n in self.loaded}

    router = PinnedRouter(
        models={n: os.path.join(weights_dir, n) for n in served},
        device=device or os.environ.get("LAYA_DEVICE") or None,
        default=served[0],
        max_loaded=len(served),
        auto_task_detection=False,
        sha256_digests={n: dict(digests[n]) for n in served} if digests else None,
    )
    return router


def build_app(router: Any, api_key: Optional[str]):
    """laya-serve's own app, plus: /health behind the key, an open /livez, no API docs."""
    from fastapi.responses import JSONResponse
    from laya.serve import create_app

    app = create_app(router)
    # Stock FastAPI publishes these; nothing outside the edge function needs them.
    app.docs_url = app.redoc_url = app.openapi_url = None
    app.router.routes = [r for r in app.router.routes if getattr(r, "path", None) not in ("/docs", "/docs/oauth2-redirect", "/redoc", "/openapi.json")]
    expected = ("Bearer " + api_key).encode("utf-8", "surrogateescape") if api_key else b""

    # Every route but /livez needs the key, checked here as well as by laya-serve itself (which reads
    # LAYA_API_KEY from the environment), so the key is enforced even if the two ever disagree.
    @app.middleware("http")
    async def guard(request, call_next):
        if api_key and request.url.path != "/livez":
            supplied = (request.headers.get("authorization") or "").encode("utf-8", "surrogateescape")
            if not hmac.compare_digest(supplied, expected):
                return JSONResponse({"detail": "invalid or missing bearer token"}, status_code=401)
        return await call_next(request)

    @app.get("/livez")
    def livez() -> Dict[str, str]:
        return {"status": "ok"}

    return app


def read_api_key() -> Optional[str]:
    """LAYA_API_KEY_FILE (a mounted secret, preferred) or LAYA_API_KEY. The file variable is removed
    from the environment once read; the key is put where laya-serve's own check reads it."""
    path = os.environ.pop("LAYA_API_KEY_FILE", "")
    if path:
        try:
            with open(path, encoding="utf-8") as fh:
                value = fh.read().strip()
        except (OSError, UnicodeError):
            _die("cannot read LAYA_API_KEY_FILE")
        if not value or "\0" in value:
            _die("LAYA_API_KEY_FILE is empty or invalid")
        os.environ["LAYA_API_KEY"] = value
    key = (os.environ.get("LAYA_API_KEY") or "").strip()
    if key and len(key) < 32:
        _die("LAYA_API_KEY must be at least 32 characters (use: openssl rand -hex 32)")
    return key or None


def main() -> None:
    api_key = read_api_key()
    if not api_key and os.environ.get("LAYA_ALLOW_NO_KEY") != "1":
        _die("LAYA_API_KEY (or LAYA_API_KEY_FILE) is required; set LAYA_ALLOW_NO_KEY=1 only for local development")
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")

    import laya
    if getattr(laya, "__version__", LAYA_VERSION) != LAYA_VERSION:
        _die("laya %s installed; this launcher is reviewed for %s" % (getattr(laya, "__version__", "?"), LAYA_VERSION))

    weights_dir = os.environ.get("LAYA_WEIGHTS_DIR", DEFAULT_WEIGHTS_DIR)
    models = served_models()
    manifest = read_manifest(weights_dir)
    revisions = verify_weights(weights_dir, manifest, models)

    from laya.serve import _apply_thread_limit, _resolve_port  # noqa: PLC2701 -- same knobs as stock laya-serve
    _apply_thread_limit()
    router = make_router(models, weights_dir, revisions,
                         digests={n: manifest["models"][n]["sha256"] for n in models})
    # Load every served checkpoint before binding, so /livez only answers once requests can be served.
    router.preload(models)

    import uvicorn
    uvicorn.run(
        build_app(router, api_key),
        host=os.environ.get("LAYA_HOST", "0.0.0.0"),
        port=_resolve_port(),
        log_level=os.environ.get("LAYA_LOG_LEVEL", "info"),
        # Access logs carry method + path + status only; request bodies (participant text) are never logged.
        access_log=os.environ.get("LAYA_ACCESS_LOG", "1") == "1",
        proxy_headers=True,
        server_header=False,
    )


if __name__ == "__main__":
    main()
