"""Only launch console probes. No visible windows or live Hermes sessions."""
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import release_desktop as desktop
import release_queue_build as builder
import release_workflow as wf


@unittest.skipUnless(os.name == "nt", "Windows desktops")
class BackgroundTests(unittest.TestCase):
    def test_child_and_grandchild_validate_desktop_and_forward_status(self):
        probe = ("import os,sys,subprocess; "
                 "name=os.environ['HCV_FUNCTIONAL_DESKTOP']; "
                 "subprocess.run([sys.executable,'-I','-B',sys.argv[1],'--verify',name],check=True); "
                 "print(name);print('failure marker',file=sys.stderr);sys.exit(27)")
        result = desktop.run([sys.executable, "-I", "-B", "-c", probe, desktop.__file__],
                             ROOT, dict(os.environ), timeout=12)
        self.assertEqual(27, result.returncode, result.stderr)
        marker, actual = result.stdout.strip().splitlines()
        self.assertEqual(marker, "HCV_PRIVATE_DESKTOP " + actual)
        self.assertTrue(actual.startswith("hcv-check-"))
        self.assertIn("failure marker", result.stderr)

    def test_invalid_isolation_fails_closed(self):
        with self.assertRaises(RuntimeError):
            desktop._verify("hcv-check-invalid")
        args = ['pwsh', '-NoProfile', '-File', 'verification/run-local.ps1', '-Focus', 'model-menu']
        with patch.object(desktop, 'run', side_effect=OSError('private desktop failed')), \
                patch.object(subprocess, 'run') as ordinary:
            for runner in (wf.command, builder._bounded_command):
                with self.assertRaises(OSError):
                    runner(args, ROOT, dict(os.environ))
            ordinary.assert_not_called()

    def test_functional_only(self):
        prefix = ['pwsh', '-NoProfile', '-File', 'verification/run-local.ps1', '-Focus']
        for focus in [*wf.BRANCH_JSON, *wf.BRANCH_IMAGES]:
            self.assertTrue(wf.background_check([*prefix, focus]), focus)
        for focus in ['deep-performance', 'chat-stream-performance', 'responsiveness']:
            self.assertFalse(wf.background_check([*prefix, focus]))
        self.assertFalse(wf.background_check([*prefix[:3], wf.PERFORMANCE_RUNNER]))

    def test_timeout_remains_bounded(self):
        with self.assertRaises(subprocess.TimeoutExpired):
            desktop.run([sys.executable, "-I", "-B", "-c", "import time; time.sleep(20)"],
                        ROOT, dict(os.environ), timeout=1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
