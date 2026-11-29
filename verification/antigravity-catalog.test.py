"""Read-only Antigravity catalog contract using a disposable HTTP test app."""
from contextlib import contextmanager
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient


SOURCE = Path(__file__).resolve().parents[1] / "source/usage-backend/dashboard/plugin_api.py"
CATALOG = "/api/plugins/hermes-codex-visual/antigravity/models"
AGY = str(Path("agy", "bin", "agy.exe"))
PROFILE = SimpleNamespace(name="antigravity-oauth", auth_type="external_process")
EXAMPLES = (
    "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)\r\n"
    "gemini-4-neon-low\tGemini 4 Neon (Low)\r\n"
    "gemini-pro-orchestrator\tOrchestrator (Carbon)\r\n"
)
EXPECTED_MODELS = [
    {"id": "gemini-4-neon-xhigh", "label": "Gemini 4 Neon (XHigh)"},
    {"id": "gemini-4-neon-low", "label": "Gemini 4 Neon (Low)"},
    {"id": "gemini-pro-orchestrator", "label": "Orchestrator (Carbon)"},
]


class AntigravityCatalogTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location("hcv_antigravity_catalog_test_api", SOURCE)
        cls.api = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.api)
        app = FastAPI()
        app.include_router(cls.api.router, prefix="/api/plugins/hermes-codex-visual")
        cls.client = TestClient(app)
        cls.addClassCleanup(cls.client.close)

    @contextmanager
    def provider(self, profile=PROFILE, command="agy", executable=AGY):
        with (
            patch("providers.get_provider_profile", return_value=profile) as lookup,
            patch("hermes_cli.auth_external_process.external_process_command", return_value=command) as configured,
            patch("hermes_cli.auth_external_process.resolve_external_process_command", return_value=executable) as resolved,
        ):
            yield lookup, configured, resolved

    def test_get_returns_ordered_real_variant_ids_and_safe_labels(self):
        messy = (
            "Fetching available models...\n"
            "--extra-arg\tUnsafe command argument\n"
            "space in id\tInvalid\n"
            "../path\tUnsafe\n"
            "gemini-4-bad\tUnprintable\x1b[31m\n"
            "empty-label\t \n"
        )
        with self.provider() as (lookup, configured, resolved):
            with patch("subprocess.run", return_value=subprocess.CompletedProcess(
                [AGY, "models"], 0, EXAMPLES + messy + "gemini-4-neon-low\tDuplicate\n"
            )) as run:
                response = self.client.get(CATALOG)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"models": EXPECTED_MODELS})
        lookup.assert_called_once_with("antigravity-oauth")
        configured.assert_called_once_with(PROFILE)
        resolved.assert_called_once_with("agy")
        run.assert_called_once_with(
            [AGY, "models"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, encoding="utf-8", errors="replace",
            timeout=8, creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )

    def test_unavailable_or_wrong_provider_runs_no_process(self):
        for profile in (None, SimpleNamespace(name="antigravity-oauth", auth_type="oauth")):
            with self.subTest(profile=profile), self.provider(profile) as (_, configured, resolved):
                with patch("subprocess.run") as run:
                    response = self.client.get(CATALOG)
                self.assertEqual(response.status_code, 503)
                configured.assert_not_called()
                resolved.assert_not_called()
                run.assert_not_called()

    def test_missing_explicit_executable_does_not_fall_back_silently(self):
        with self.provider(command="missing-agy-executable", executable=None):
            with patch("subprocess.run") as run:
                response = self.client.get(CATALOG)
        self.assertEqual(response.status_code, 503)
        run.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "Windows installer location")
    def test_windows_installer_path_works_before_path_is_reloaded(self):
        with tempfile.TemporaryDirectory(prefix="hcv-agy-path-") as temp:
            exe = Path(temp) / "agy" / "bin" / "agy.exe"
            exe.parent.mkdir(parents=True)
            exe.touch()
            with self.provider(executable=None), patch.dict(os.environ, {"LOCALAPPDATA": temp}):
                with patch("subprocess.run", return_value=subprocess.CompletedProcess(
                    [str(exe), "models"], 0, EXAMPLES
                )) as run:
                    response = self.client.get(CATALOG)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(run.call_args.args[0], [str(exe), "models"])

    def test_empty_malformed_and_oversize_results_are_unavailable(self):
        for output in ("", "Fetching models\nno catalog here\n", EXAMPLES + "a" * 128_001):
            with self.subTest(length=len(output)), self.provider():
                with patch("subprocess.run", return_value=subprocess.CompletedProcess([AGY, "models"], 0, output)):
                    response = self.client.get(CATALOG)
            self.assertEqual(response.status_code, 503)
            self.assertEqual(set(response.json()), {"detail"})

    def test_failure_details_never_include_command_output(self):
        cases = (
            {"return_value": subprocess.CompletedProcess([AGY, "models"], 1, EXAMPLES, "private stderr")},
            {"side_effect": subprocess.TimeoutExpired([AGY, "models"], 8, stderr="private stderr")},
            {"side_effect": OSError("private path")},
        )
        for options in cases:
            with self.subTest(options=options), self.provider():
                with patch("subprocess.run", **options):
                    response = self.client.get(CATALOG)
            self.assertEqual(response.status_code, 503)
            self.assertEqual(set(response.json()), {"detail"})
            self.assertNotIn("private", response.text)


if __name__ == "__main__":
    unittest.main()
