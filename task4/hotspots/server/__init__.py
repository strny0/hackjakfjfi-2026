"""The FastAPI backend. It depends on hotspots.analysis, .io and .report, never the other way round."""
from .app import TASK_DIR, client_key, create_app

__all__ = ["TASK_DIR", "client_key", "create_app"]
