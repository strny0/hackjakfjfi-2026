"""Call a running server (python -m hotspots serve) with stdlib urllib: /api/config, /api/sites, the manifest.

From task4/: python examples/api_client.py [--base http://127.0.0.1:8000]
"""
import argparse
import json
import urllib.request

ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
ap.add_argument("--base", default="http://127.0.0.1:8000", help="server URL (default: http://127.0.0.1:8000)")
args = ap.parse_args()
base = args.base.rstrip("/")


def get(path):
    with urllib.request.urlopen(base + path, timeout=30) as r:
        return json.load(r)


config = get("/api/config")
print(f"/api/config: resultsUrl={config['resultsUrl']}, liveLink={config['liveLink']}, "
      f"Google Maps key {'set' if config['googleMapsApiKey'] else 'not set'}, "
      f"Cesium token {'set' if config['cesiumIonToken'] else 'not set'}")
sites = get("/api/sites")
print(f"/api/sites: {len(sites['sites'])} listed ({', '.join(s['id'] for s in sites['sites'])}), "
      f"candidate nuclides {', '.join(sites['nuclides'])}")
manifest = get("/results/manifest.json")
print(f"/results/manifest.json: dataset {manifest['name']}, {len(manifest['layers'])} layers, "
      f"default site {manifest['default_site']}, generated {manifest['generated']}")
