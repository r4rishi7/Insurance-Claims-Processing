# ClaimGuard Embedding Service — CPU-only Docker image
# Compatible with Hugging Face Spaces (Docker SDK, non-root UID 1000, port 7860)
# as well as Render / other container platforms honoring $PORT.
FROM python:3.13-slim

# Create non-root user (UID 1000 is required by Hugging Face Spaces) and pre-own app/cache dirs
RUN useradd -m -u 1000 user && \
    mkdir -p /home/user/app/.hf_cache && \
    chown -R user:user /home/user/app

ENV HOME=/home/user \
    PATH="/home/user/.local/bin:${PATH}" \
    HF_HOME=/home/user/app/.hf_cache \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /home/user/app

# Install CPU-only PyTorch first (matches requirements.txt & avoids multi-GB CUDA wheels)
COPY --chown=user:user requirements.txt ./
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch==2.15.0 && \
    pip install --no-cache-dir -r requirements.txt

# Copy only the FastAPI service code
COPY --chown=user:user app.py embedder.py ./

# Run as non-root user and pre-cache the 384-dim sentence-transformers model
USER user
RUN mkdir -p "${HF_HOME}" && \
    python -c "from sentence_transformers import SentenceTransformer; SentenceTransformer('sentence-transformers/all-MiniLM-L6-v2', device='cpu')"

EXPOSE 7860

CMD ["sh", "-c", "uvicorn app:app --host 0.0.0.0 --port ${PORT:-7860}"]
