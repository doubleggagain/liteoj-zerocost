FROM python:3.11-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    JUDGE_CONCURRENCY=1 \
    TC_CACHE_DIR=/tmp/oj_tc_cache \
    TC_CACHE_MAX_MB=64

RUN apt-get update && \
    apt-get install -y --no-install-recommends g++ libc6-dev && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

COPY backend /app/backend
COPY frontend /app/frontend

# Restrict /app/backend permissions so nobody (UID 65534) inside sandbox cannot inspect source files
RUN chmod -R 700 /app/backend && mkdir -p /tmp/oj_tc_cache

EXPOSE 10000

CMD ["sh", "-c", "uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-10000} --workers 1"]
