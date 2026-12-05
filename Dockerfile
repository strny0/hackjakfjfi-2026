# Task 4 "Show Me the Hotspots!": pipeline + server + web app in one image.
# Build from the repository root (the pipeline reads assignments/4/Dataset.zip):
#   docker build -t hotspots .
#   docker run --rm -p 8000:8000 hotspots            # http://localhost:8000/web/
# or: docker compose up --build
FROM python:3.12-slim

# rasterio's manylinux wheel needs libexpat, which the slim image lacks.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libexpat1 \
    && rm -rf /var/lib/apt/lists/*

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    MPLCONFIGDIR=/tmp/matplotlib

WORKDIR /app/task4
COPY task4/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY assignments/4/Dataset.zip /app/assignments/4/Dataset.zip
COPY task4/ ./

# Uploaded sites, dig sessions and AR logs live outside the app tree (mount a volume on /data).
RUN mkdir -p /data/logs /data/sessions /data/sites
VOLUME ["/data"]

EXPOSE 8000
# Serves the committed results/. To recompute them first:
#   docker run --rm hotspots python -m hotspots run --config config.yaml
CMD ["python", "-m", "hotspots", "serve", "--config", "config.yaml", "--http", "--no-run", \
     "--host", "0.0.0.0", "--port", "8000", \
     "--logs", "/data/logs", "--sessions", "/data/sessions", "--sites", "/data/sites"]
