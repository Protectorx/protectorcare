# ProtectorCare Laya decision server: laya-serve 0.3.21 (Apache-2.0, Convai Innovations) behind
# ProtectorCare's launcher (protectorcare_laya.py), CPU only, weights baked in at a pinned revision.
# Build and run instructions: docs/laya-hosting.md. Nothing from the Laya source repository is copied
# in; laya comes from PyPI, pinned by SHA-256.
#
#   docker build -t protectorcare-laya:0.3.21 \
#     --build-arg LAYA_SERVED_MODELS=english \
#     --build-arg LAYA_EXPECTED_SHA256='<JSON printed by the first reviewed build>' laya-server/
ARG PYTHON_IMAGE=python:3.11-slim-bookworm

FROM ${PYTHON_IMAGE} AS build
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

# torch from the PyTorch CPU index (no CUDA libraries). Same version Laya's own image builds with.
ARG TORCH_VERSION=2.14.0
RUN pip install "torch==${TORCH_VERSION}" --index-url https://download.pytorch.org/whl/cpu \
    && python -c "import torch, sys; sys.exit(0 if torch.version.cuda is None else 'CUDA torch installed')"
COPY requirements.txt laya-pin.txt /tmp/
RUN pip install -r /tmp/requirements.txt \
    && pip install --no-deps --require-hashes -r /tmp/laya-pin.txt \
    && pip check

# Weights: downloaded ONCE, here, at a full commit SHA; digests recorded in MANIFEST.json and, from the
# second build on, compared with LAYA_EXPECTED_SHA256 (the build fails on any difference).
# english by default, matching laya.ts readLayaConfig; why: docs/laya-hosting.md §3.
ARG LAYA_SERVED_MODELS=english
ARG LAYA_WEIGHTS_REVISION=55cf4c4ebb4ebe31b2550e8bdf3bd21b99753851
ARG LAYA_EXPECTED_SHA256=
COPY fetch_weights.py /tmp/fetch_weights.py
RUN LAYA_SERVED_MODELS="${LAYA_SERVED_MODELS}" LAYA_WEIGHTS_REVISION="${LAYA_WEIGHTS_REVISION}" \
    LAYA_EXPECTED_SHA256="${LAYA_EXPECTED_SHA256}" LAYA_WEIGHTS_DIR=/opt/laya/weights HF_HOME=/tmp/hf \
    python /tmp/fetch_weights.py && rm -rf /tmp/hf

FROM ${PYTHON_IMAGE} AS runtime
LABEL org.opencontainers.image.title="ProtectorCare Laya decision server" \
      org.opencontainers.image.description="laya-serve 0.3.21 behind the ProtectorCare launcher; CPU; weights baked in" \
      org.opencontainers.image.licenses="Apache-2.0"
ARG LAYA_SERVED_MODELS=english
# TORCH_DISABLE_NATIVE_JIT: Laya #365 (torch 2.14 JIT needs a compiler this image does not carry).
# HF_HUB_OFFLINE / TRANSFORMERS_OFFLINE: the running server makes no outbound calls.
ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    TORCH_DISABLE_NATIVE_JIT=1 TOKENIZERS_PARALLELISM=false USE_TF=0 USE_TORCH=1 \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 HF_HOME=/tmp/hf \
    LAYA_DEVICE=cpu LAYA_THREADS=4 OMP_NUM_THREADS=4 \
    LAYA_SERVED_MODELS=${LAYA_SERVED_MODELS} LAYA_WEIGHTS_DIR=/opt/laya/weights \
    LAYA_HOST=0.0.0.0 LAYA_PORT=8000 LAYA_MAX_CONCURRENT=16
RUN groupadd --gid 10001 laya && useradd --uid 10001 --gid laya --no-create-home --shell /usr/sbin/nologin laya
COPY --from=build /opt/venv /opt/venv
COPY --from=build --chown=root:root /opt/laya/weights /opt/laya/weights
COPY --chown=root:root protectorcare_laya.py /opt/laya/protectorcare_laya.py
COPY --chown=root:root THIRD_PARTY.md /usr/share/doc/protectorcare-laya/THIRD_PARTY.md
# Apache-2.0 §4(a): the licence travels with the redistributed package (the wheel ships it).
RUN mkdir -p /usr/share/doc/laya \
    && cp /opt/venv/lib/python3.11/site-packages/laya-0.3.21.dist-info/licenses/LICENSE /usr/share/doc/laya/LICENSE \
    && chmod -R a-w /opt/laya && chmod -R a+rX /opt/laya
USER laya
WORKDIR /tmp
EXPOSE 8000
# /livez is the only unauthenticated route and says nothing but "ok". The launcher loads and verifies
# every served checkpoint before it binds, so a healthy container can answer.
HEALTHCHECK --interval=30s --timeout=5s --start-period=180s --retries=3 \
  CMD ["python", "-c", "import urllib.request,os; urllib.request.urlopen('http://127.0.0.1:%s/livez' % os.environ.get('LAYA_PORT','8000'), timeout=4)"]
# Key: LAYA_API_KEY_FILE (a mounted secret file, preferred) or LAYA_API_KEY.
ENTRYPOINT ["python", "/opt/laya/protectorcare_laya.py"]
