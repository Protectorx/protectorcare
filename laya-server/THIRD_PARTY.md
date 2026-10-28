# Third-party software in the ProtectorCare Laya server image

| Component | Version | Licence | Source | Modified? |
|---|---|---|---|---|
| Laya (`laya` Python package, incl. `laya-serve`) | 0.3.21 | Apache-2.0 | PyPI, pinned by SHA-256 in `laya-pin.txt`; developed by Convai Innovations | No. Installed unmodified. ProtectorCare's own code (`protectorcare_laya.py`, `fetch_weights.py`) imports it and does not change it. |
| Laya checkpoints (weights) | bundle revision `55cf4c4ebb4ebe31b2550e8bdf3bd21b99753851` | The Laya README states Apache 2.0. **Not yet confirmed on the Hugging Face model cards**, and the base encoders' licences (mmBERT-base, ModernBERT-large) are not confirmed either. Confirm before production use. | Hugging Face `convaiinnovations/laya`, downloaded at image build | `tokenizer/tokenizer_config.json` may be normalised at build by Laya's own `_fix_tokenizer_config` (the same change Laya makes at load time) |
| PyTorch (CPU) | 2.14.0 | BSD-3-Clause | download.pytorch.org CPU index | No |
| transformers, huggingface_hub, tokenizers, safetensors, FastAPI, Starlette, Uvicorn and the rest of `requirements.txt` | as pinned | Apache-2.0 / MIT / BSD / ISC (per package) | PyPI | No |

The Laya licence text is copied into the image at `/usr/share/doc/laya/LICENSE` (Apache-2.0 §4(a)).
The Laya repository has no NOTICE file.

**Trademark (Apache-2.0 §6):** the licence grants no right to use the name "Laya" as a product
name. ProtectorCare's screens call the feature "Laya decisions" and name it as the open-source model
it runs on. Get the owner's or counsel's view before using "Laya" in marketing or product branding
(for example, the earlier "Laya Intelligence Suite" name). This is not legal advice.
