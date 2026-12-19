"""Hermes loads the Git dashboard as a standalone file and reads its router."""

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path


_entry = Path(__file__).resolve().parents[1] / "source" / "usage-backend" / "dashboard" / "plugin_api.py"
_spec = spec_from_file_location("hermes_codex_visual_git_dashboard", _entry)
if _spec is None or _spec.loader is None:
    raise ImportError(f"Cannot load the dashboard from {_entry}")
_api = module_from_spec(_spec)
_spec.loader.exec_module(_api)
router = _api.router
