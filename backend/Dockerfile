# TRACE backend (API or worker). Build context is the REPOSITORY ROOT:
#   docker build -f backend/Dockerfile -t trace-backend .
# The app finds config/ relative to the repo root, so the image keeps the same layout (/app/backend, /app/config).
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /app/backend
COPY backend/pyproject.toml ./
COPY backend/app ./app
COPY backend/alembic.ini ./alembic.ini
COPY backend/migrations ./migrations
COPY config /app/config
RUN pip install . && useradd --create-home --uid 10001 trace && mkdir -p /data && chown trace /data
USER trace
ENV TRACE_DATABASE_URL=sqlite:////data/trace.db
VOLUME ["/data"]
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD python -c "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/api/v1/health', timeout=2)"
# API:    docker run -p 8000:8000 -v trace-data:/data --env-file .env trace-backend
# Worker: docker run --env-file .env -e TRACE_TRACE_API_URL=http://api:8000 trace-backend python -m app.worker
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
