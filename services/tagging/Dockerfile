# Tagging Lambdas (plate reading + timing solver): Python 3.12 on arm64, ONNX models on CPU.
# Built by CDK (DockerImageCode.fromImageAsset); dependencies come from uv.lock.
FROM ghcr.io/astral-sh/uv:0.11 AS uv

FROM public.ecr.aws/lambda/python:3.12
COPY --from=uv /uv /usr/local/bin/uv
COPY pyproject.toml uv.lock ./
# The lock already swaps opencv-python for the headless build; --no-deps keeps pip from
# pulling the GUI build back in through rapidocr's metadata.
RUN uv export --frozen --no-dev --no-emit-project --no-hashes -o /tmp/requirements.txt \
 && uv pip install --system --no-cache --no-deps -r /tmp/requirements.txt \
      --target "${LAMBDA_TASK_ROOT}" \
 && rm /usr/local/bin/uv /tmp/requirements.txt
COPY src/lapsnap_tagging "${LAMBDA_TASK_ROOT}/lapsnap_tagging"
# Load the OCR models at build time so a broken model download fails the build, not a photo.
RUN python -c "from rapidocr_onnxruntime import RapidOCR; RapidOCR()"
CMD ["lapsnap_tagging.handler.tagging_handler"]
