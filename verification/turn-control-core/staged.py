"""Use only the exact companion files produced by this checkout's staging script."""
import hashlib
import importlib.abc
import importlib.util
import os
from pathlib import Path
import runpy
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
TMP = ROOT / ".local/stop-core-tests"
DEFAULT = ROOT / ".local/hermes-turn-control-check/candidate"


def verify(folder, expected):
    if not folder.is_dir() or folder.is_symlink() or folder.is_junction():
        raise RuntimeError(f"Missing or redirected candidate {folder}. Run run_tests.py --prepare")
    names = set()
    for path in folder.rglob("*"):
        if path.is_symlink() or path.is_junction():
            raise RuntimeError(f"Redirected candidate path {path}")
        if path.is_file():
            names.add(path.relative_to(folder).as_posix())
    missing = expected.keys() - names
    extra = names - expected.keys()
    changed = {name for name in names & expected.keys() if (folder / name).read_bytes() != expected[name]}
    if missing or extra or changed:
        raise RuntimeError("Staged turn-control modules differ. Run run_tests.py --prepare. "
                           f"Missing {sorted(missing)}, unexpected {sorted(extra)}, changed {sorted(changed)}")
    return {name: hashlib.sha256(raw).hexdigest() for name, raw in sorted(expected.items())}


def mount(prepare=False):
    stage = runpy.run_path(str(ROOT / "scripts/stage-hermes-turn-control.py"))
    TMP.mkdir(parents=True, exist_ok=True)
    scratch = None
    if prepare:
        scratch = tempfile.TemporaryDirectory(prefix="stage-", dir=TMP)
        folder = Path(scratch.name)
        _, expected = stage["write_candidate"](folder)
    else:
        folder = Path(os.environ.get("HCV_TURN_TEST_STAGE", DEFAULT))
        _, expected = stage["candidates"]()
    hashes = verify(folder, expected)
    os.environ["HCV_TURN_TEST_STAGE"] = str(folder)

    # Intercept nested modules too, even when a package comes from the runtime.
    class Overlay(importlib.abc.MetaPathFinder):
        def find_spec(self, fullname, path=None, target=None):
            name = fullname.replace(".", "/") + ".py"
            if name in expected:
                return importlib.util.spec_from_file_location(fullname, folder / name)

    sys.meta_path.insert(0, Overlay())
    return folder, hashes, scratch
