"""A mismatched or mixed core must be rejected before importing tests."""
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile


def test_mix_staged_inputs_is_reported_before_discovery():
    here = Path(__file__).resolve().parents[1]
    stage = runpy.run_path(str(here.parents[1] / "scripts/stage-hermes-turn-control.py"))
    with tempfile.TemporaryDirectory(prefix="mixed-stage-") as folder:
        path = Path(folder)
        stage["write_candidate"](path)
        (path / "gateway/hcv_tree_owner.py").write_text("raise AssertionError('stale code ran')", encoding="utf-8")
        (path / "obsolete.py").write_text("# stale", encoding="utf-8")
        (path / "tools/hcv_inproc_tree.py").unlink()
        result = subprocess.run([sys.executable, "-B", str(here / "run_tests.py"), "profile_qualified"],
                                env=dict(os.environ, HCV_TURN_TEST_STAGE=folder),
                                capture_output=True, text=True, timeout=30)
        assert result.returncode != 0
        for expected in ("changed ['gateway/hcv_tree_owner.py']", "unexpected ['obsolete.py']",
                         "Missing ['tools/hcv_inproc_tree.py']"):
            assert expected in result.stderr, result.stderr
        assert "stale code ran" not in result.stderr and "Ran " not in result.stderr
