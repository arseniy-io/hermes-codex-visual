"""Check Git discovery without a running Hermes or installed FastAPI."""

from importlib import import_module
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import sys
import unittest
from unittest.mock import MagicMock, patch


ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "source/usage-backend"


def load(name, path):
    spec = spec_from_file_location(name, path)
    module = module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


class GitLayoutTest(unittest.TestCase):
    def test_discovery_files_and_single_backend(self):
        self.assertTrue((ROOT / "plugin.js").is_file())
        for name in ("plugin.yaml", "dashboard/manifest.json"):
            self.assertEqual((ROOT / name).read_bytes(), (BACKEND / name).read_bytes())
        for source in BACKEND.glob("*.py"):
            if source.name != "__init__.py":
                self.assertFalse((ROOT / source.name).exists(), source.name)

    def test_package_registration_and_standalone_dashboard(self):
        fastapi = MagicMock()
        fastapi.APIRouter.side_effect = MagicMock
        with patch.dict(sys.modules, {"fastapi": fastapi}):
            entry = load("hermes_git_test", ROOT / "__init__.py")
            agent = import_module(".source.usage-backend", entry.__name__)
            self.assertEqual(Path(agent.__file__), BACKEND / "__init__.py")
            ctx = MagicMock()
            with patch.object(agent.activity, "_install_review_observer"):
                entry.register(ctx)
            ctx.register_tool.assert_called_once()
            ctx.register_hook.assert_any_call("transform_tool_result", agent.activity.proposal_notification)

            dashboard = load("git_dashboard_test", ROOT / "dashboard/plugin_api.py")
            self.assertEqual(Path(dashboard._api.__file__), BACKEND / "dashboard/plugin_api.py")
            self.assertIs(dashboard.router, dashboard._api.router)
            dashboard.router.get.assert_any_call("/health")


if __name__ == "__main__":
    unittest.main()
