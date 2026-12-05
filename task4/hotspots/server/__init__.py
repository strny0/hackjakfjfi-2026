"""The FastAPI backend: app.py (create_app), sites, sessions, readings and deliverables routes, analytics, certs.
It depends on hotspots.analysis, .io and .report, never the other way round.

    create_app, client_key, TASK_DIR

The other names of the old hotspots.server module (now app.py) still resolve here, and setting one (as tests do
with monkeypatch) sets it in app.py.
"""
from .._compat import forward
from . import app
from .app import TASK_DIR, client_key, create_app

__all__ = ["TASK_DIR", "client_key", "create_app"]

forward(__name__, app)
