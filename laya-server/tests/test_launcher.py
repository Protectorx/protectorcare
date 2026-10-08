"""Tests for protectorcare_laya.py against the REAL laya-serve app from the pinned laya wheel.

The model is replaced by a stub agent attached to the router (no torch, no weights needed), so these
check the launcher's guards and laya-serve's request handling, not Laya's answers.

    python -m venv /tmp/laya-test && /tmp/laya-test/bin/pip install -r laya-server/requirements.txt httpx \
      && /tmp/laya-test/bin/pip install --no-deps --require-hashes -r laya-server/laya-pin.txt
    /tmp/laya-test/bin/python -m unittest discover -s laya-server/tests -v
"""
import hashlib
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import protectorcare_laya as pl  # noqa: E402

KEY = "k" * 40
AUTH = {"Authorization": "Bearer " + KEY}
Q = {"safety": {"type": "noul", "instructions": "Is someone at risk?"}}


class StubAgent:
    """Answers in laya/agent.py's shape. Synthetic: exercises the HTTP layer only."""
    device = "cpu"

    def system_one(self, state, questions, lang=None, **_kw):
        answers = {}
        for qid, q in questions.items():
            if q.get("type") not in ("choice", "score", "noul"):
                raise ValueError("question %r: unknown type %r" % (qid, q.get("type")))
            answers[qid] = {"type": "noul", "noul": 0.25, "confidence": 0.75, "answer_confidence": 0.75, "action": {"act_probability": 0.5}}
        return {"model": "laya-rl-agent", "answers": answers, "usage": {"input_tokens": 3, "output_tokens": 0}}


def client():
    from fastapi.testclient import TestClient
    router = pl.make_router(["multilingual"], "/nonexistent", {"multilingual": "a" * 40})
    router.attach("multilingual", StubAgent())
    return TestClient(pl.build_app(router, KEY))


class LauncherHttp(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.c = client()

    def test_livez_is_the_only_open_route(self):
        self.assertEqual(self.c.get("/livez").json(), {"status": "ok"})
        self.assertEqual(self.c.get("/health").status_code, 401)
        self.assertEqual(self.c.post("/v1/systemone", json={"state": "x", "questions": Q, "model": "multilingual"}).status_code, 401)
        self.assertEqual(self.c.get("/health", headers={"Authorization": "Bearer " + "x" * 40}).status_code, 401)

    def test_health_with_key_reports_build_revision(self):
        h = self.c.get("/health", headers=AUTH).json()
        self.assertEqual(h["status"], "ok")
        self.assertEqual(h["loaded"], ["multilingual"])
        self.assertEqual(h["revisions"], {"multilingual": "a" * 40})

    def test_api_docs_are_off(self):
        for p in ("/docs", "/redoc", "/openapi.json"):
            self.assertEqual(self.c.get(p, headers=AUTH).status_code, 404, p)

    def test_explicit_served_model_only(self):
        r = self.c.post("/v1/systemone", json={"state": "x", "questions": Q}, headers=AUTH)
        self.assertEqual(r.status_code, 422)
        self.assertIn("explicit 'model'", r.json()["detail"])
        for m in ("english", "typed-decisions", "convaiinnovations/laya-typed-decisions"):
            r = self.c.post("/v1/systemone", json={"state": "x", "questions": Q, "model": m}, headers=AUTH)
            self.assertEqual(r.status_code, 422, m)

    def test_decision_shape_and_timing_header(self):
        r = self.c.post("/v1/systemone", json={"state": "x", "questions": Q, "model": "multilingual"}, headers=AUTH)
        self.assertEqual(r.status_code, 200, r.text)
        j = r.json()
        self.assertEqual(j["answers"]["safety"]["type"], "noul")
        self.assertEqual(j["routing"]["model"], "multilingual")
        self.assertIn("x-inference-time-ms", r.headers)

    def test_laya_serve_validation_still_applies(self):
        r = self.c.post("/v1/systemone", json={"questions": Q, "model": "multilingual"}, headers=AUTH)
        self.assertEqual(r.status_code, 400)  # state required (laya 0.3.21)
        r = self.c.post("/v1/systemone", json={"state": "x", "questions": {"a": {"type": "extract", "instructions": "?"}}, "model": "multilingual"}, headers=AUTH)
        self.assertEqual(r.status_code, 422)


class LauncherStartupChecks(unittest.TestCase):
    def test_served_models(self):
        self.assertEqual(pl.served_models("multilingual"), ["multilingual"])
        self.assertEqual(pl.served_models("multilingual, english,multilingual"), ["multilingual", "english"])
        for bad in ("", "typed-decisions", "multilingual,gpt"):
            with self.assertRaises(SystemExit):
                pl.served_models(bad)

    def _weights(self, content=b"weights"):
        d = tempfile.mkdtemp()
        os.makedirs(os.path.join(d, "multilingual"))
        with open(os.path.join(d, "multilingual", "model.safetensors"), "wb") as fh:
            fh.write(content)
        manifest = {"models": {"multilingual": {"revision": "b" * 40, "sha256": {"model.safetensors": hashlib.sha256(b"weights").hexdigest()}}}}
        with open(os.path.join(d, "MANIFEST.json"), "w") as fh:
            json.dump(manifest, fh)
        return d

    def test_weights_verified(self):
        d = self._weights()
        self.assertEqual(pl.verify_weights(d, pl.read_manifest(d), ["multilingual"]), {"multilingual": "b" * 40})

    def test_tampered_weights_refused(self):
        d = self._weights(b"tampered")
        with self.assertRaises(SystemExit):
            pl.verify_weights(d, pl.read_manifest(d), ["multilingual"])

    def test_model_missing_from_manifest_refused(self):
        d = self._weights()
        with self.assertRaises(SystemExit):
            pl.verify_weights(d, pl.read_manifest(d), ["multilingual", "english"])

    def test_api_key_rules(self):
        old = dict(os.environ)
        try:
            os.environ.pop("LAYA_API_KEY_FILE", None)
            os.environ["LAYA_API_KEY"] = "short"
            with self.assertRaises(SystemExit):
                pl.read_api_key()
            f = tempfile.NamedTemporaryFile("w", delete=False)
            f.write(KEY + "\n"); f.close()
            os.environ.pop("LAYA_API_KEY", None)
            os.environ["LAYA_API_KEY_FILE"] = f.name
            self.assertEqual(pl.read_api_key(), KEY)
            self.assertNotIn("LAYA_API_KEY_FILE", os.environ)
            self.assertEqual(os.environ.get("LAYA_API_KEY"), KEY)  # where laya-serve's own check reads it
        finally:
            os.environ.clear(); os.environ.update(old)


if __name__ == "__main__":
    unittest.main()
