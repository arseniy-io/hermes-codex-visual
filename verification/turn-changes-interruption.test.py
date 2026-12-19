"""Interrupted writes on synthetic parent and child histories with real Git and SessionDB."""
from __future__ import annotations

import hashlib
import importlib.util
from pathlib import Path
import runpy
import sqlite3
from contextlib import closing
from types import SimpleNamespace
import unittest
from unittest.mock import patch

# Reuse only the offline import guard and disposable profile from the backend suite.
fixture = runpy.run_path(str(Path(__file__).with_name("turn-changes-backend.test.py")))
from hermes_state import SessionDB

SOURCE = Path(__file__).resolve().parents[1] / "source"
capture = runpy.run_path(str(SOURCE / "hermes-timeline/file_capture.py"))["capture_after"]
PLAIN = b"0\nA\nB\nC\nD\nE\nF\n7\n"
CHANGED = PLAIN.replace(b"C\n", b"C\nX\n")
BEFORE = PLAIN + CHANGED
AFTER = CHANGED + CHANGED


class Interruption(unittest.TestCase):
    def setUp(self):
        test = fixture["TurnChangesTest"]()
        self.addCleanup(test.doCleanups)
        test.setUp()
        self.home = test.home
        self.repo = test.repo
        self.reload()

    def reload(self):
        spec = importlib.util.spec_from_file_location("turn_changes_restart", SOURCE / "usage-backend/turn_changes.py")
        self.mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.mod)
        self.mod._home = lambda: self.home

    def create(self, session, parent, filenames=("one.txt",)):
        with SessionDB(self.home / "state.db") as db:
            if parent != session:
                db.create_session(parent, "cli", profile_name="default", cwd=str(self.repo))
            db.create_session(session, "cli", parent_session_id=parent if parent != session else None,
                              profile_name="default", cwd=str(self.repo))
            db.append_message(session, "user", "Synthetic edit", message_uid=session + "-prompt")
            for name in filenames:
                target = self.repo / name
                target.write_bytes(AFTER)
                captured = capture({"path": str(target), "before": BEFORE, "cwd": str(self.repo)},
                                   SimpleNamespace(verified=True, _content_sha256=hashlib.sha256(AFTER).hexdigest()))
                self.assertIsNotNone(captured)
                db.append_message(session, "tool", '{"verified":true}', tool_name="write_file",
                                  display_metadata={"hcv_file_changes": captured})
            db.append_message(session, "assistant", "Done")
        self.session, self.parent = session, parent

    def read(self):
        value = self.mod.turn_changes(self.session, self.parent)
        self.assertEqual(len(value["turns"]), 1)
        return value["turns"][0]

    def apply(self, snapshot, action):
        return self.mod.apply_turn_changes({"sessionId": self.session, "parentId": self.parent,
            "action": action, **{k: snapshot[k] for k in ("turnId", "revision", "scope", "snapshotId")}})

    def files(self):
        return {p.name: p.read_bytes() for p in self.repo.iterdir() if p.is_file()}

    def fenced(self, snapshot):
        expected = self.files()
        self.assertFalse(snapshot["canApply"])
        self.assertTrue(snapshot["canReconcile"])
        for action in ("undo", "reapply"):
            with self.assertRaises(self.mod.HTTPException) as error:
                self.apply(snapshot, action)
            self.assertEqual(error.exception.status_code, 409)
            self.assertEqual(self.files(), expected)

    def test_interruption_before_after_write_or_process_exit_needs_explicit_comparison(self):
        for index, (session, parent) in enumerate((("main-before", "main-before"), ("child-after", "parent-after"),
                                                   ("main-after", "main-after"), ("child-before", "parent-before"),
                                                   ("crash", "crash"), ("child-crash", "parent-crash"))):
            with self.subTest(session=session):
                self.create(session, parent)
                old = self.read()
                self.assertTrue(old["canApply"])
                committed = index in (1, 2, 4)
                write = self.mod._write_change

                def interrupt(target, before, after, root):
                    if committed:
                        write(target, before, after, root)
                    if index >= 4:
                        raise KeyboardInterrupt
                    raise OSError("test interruption")

                with patch.object(self.mod, "_write_change", side_effect=interrupt) as operation:
                    if index >= 4:
                        with self.assertRaises(KeyboardInterrupt):
                            self.apply(old, "undo")
                    else:
                        self.assertEqual(self.apply(old, "undo")["status"], "unknown")
                    self.assertEqual(operation.call_count, 1)
                expected = {"one.txt": BEFORE if committed else AFTER}
                self.assertEqual(self.files(), expected)
                self.reload()
                saved = self.read()
                self.assertEqual(saved["status"], "inflight" if index >= 4 else "unknown")
                self.fenced(saved)
                with patch.object(self.mod, "_write_change", side_effect=AssertionError("comparison wrote a file")):
                    state = self.apply(saved, "reconcile")
                self.assertEqual(state["status"], "ready")
                self.assertTrue(state["canApply"])
                self.assertEqual(self.files(), expected)
                self.reload()
                confirmed = self.read()
                self.assertEqual(confirmed["nextAction"], "reapply" if committed else "undo")
                self.assertEqual(confirmed["status"], "ready")
                self.assertEqual(self.apply(confirmed, confirmed["nextAction"])["status"], "success")
                self.assertEqual(self.files(), {"one.txt": AFTER if committed else BEFORE})

    def test_partial_compares_all_files_and_never_automatically_completes_the_write(self):
        self.create("child", "parent", ("one.txt", "two.txt"))
        start = self.read()
        write = self.mod._write_change
        completed = []

        def partial(target, before, after, root):
            if completed:
                raise OSError("second path failed")
            write(target, before, after, root)
            completed.append(target.name)

        with patch.object(self.mod, "_write_change", side_effect=partial):
            self.assertEqual(self.apply(start, "undo")["status"], "partial")
        self.reload()
        snapshot = self.read()
        self.fenced(snapshot)
        current = self.files()
        self.assertEqual(sorted(current.values()), sorted((BEFORE, AFTER)))
        self.assertEqual(self.apply(snapshot, "reconcile")["status"], "partial")
        self.assertEqual(self.files(), current)
        self.fenced(self.read())
        (self.repo / completed[0]).write_bytes(AFTER)
        state = self.apply(self.read(), "reconcile")
        self.assertEqual((state["status"], state["nextAction"]), ("ready", "undo"))
        self.assertEqual(self.files(), {"one.txt": AFTER, "two.txt": AFTER})

    def test_lost_http_response_after_journal_commit_reloads_the_opposite_action(self):
        self.create("main", "main")
        old = self.read()
        self.apply(old, "undo")  # The response is deliberately discarded.
        self.reload()
        self.assertEqual(self.read()["nextAction"], "reapply")
        with self.assertRaises(self.mod.HTTPException) as error:
            self.apply(old, "undo")
        self.assertEqual(error.exception.status_code, 409)
        self.assertEqual(self.files(), {"one.txt": BEFORE})

    def test_child_opened_as_main_cannot_bypass_an_interruption_or_a_new_revision(self):
        self.create("child", "parent")
        child = self.read()
        self.parent = "child"
        main = self.read()
        self.parent = "parent"
        with patch.object(self.mod, "_write_change", side_effect=OSError("interruption before rename")):
            self.assertEqual(self.apply(child, "undo")["status"], "unknown")
        self.reload()
        self.parent = "child"
        self.fenced(self.read())
        with self.assertRaises(self.mod.HTTPException) as error:
            self.apply(main, "undo")
        self.assertEqual(error.exception.status_code, 409)
        self.assertEqual(self.files(), {"one.txt": AFTER})
        self.assertEqual(self.apply(self.read(), "reconcile")["status"], "ready")
        self.parent = "parent"
        self.assertTrue(self.read()["canApply"])
        self.assertEqual(self.apply(self.read(), "undo")["status"], "success")
        self.parent = "child"
        self.assertEqual(self.read()["nextAction"], "reapply")
        self.assertEqual(self.files(), {"one.txt": BEFORE})

    def test_patch_read_byte_guard_counts_encoded_size_independently_of_rows(self):
        self.create("main", "main")
        with SessionDB(self.home / "state.db") as db:
            db.append_message("main", "assistant", "я" * 2048)
        with patch.object(self.mod, "_LIMIT", 1024):
            with self.assertRaises(self.mod.HTTPException) as error:
                self.read()
            self.assertEqual(error.exception.status_code, 413)
        self.assertTrue(self.read()["canApply"])

    def test_existing_patch_at_9999_and_10000_rows_becomes_unavailable_at_10001(self):
        self.create("main", "main")
        with closing(sqlite3.connect(self.home / "state.db")) as db:
            count = db.execute("SELECT COUNT(*) FROM messages WHERE session_id='main'").fetchone()[0]
            for size in (9999, 10000, 10001):
                db.executemany("""INSERT INTO messages(session_id, role, content, timestamp, message_uid)
                                  VALUES('main','assistant','ok',?,?)""",
                               ((1900000000 + row, "row-" + str(row)) for row in range(count, size)))
                db.commit()
                count = size
                if size <= 10000:
                    self.assertTrue(self.read()["canApply"])
                else:
                    with self.assertRaises(self.mod.HTTPException) as error:
                        self.read()
                    self.assertEqual(error.exception.status_code, 413)


if __name__ == "__main__":
    unittest.main(verbosity=2)
