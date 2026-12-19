from __future__ import annotations
import importlib.util
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import os
import sys
import types
import ast
from contextlib import ExitStack, contextmanager
sys._hermes_relaunched = True
# Database classification imports conversation_loop's pure carrier constants.
# Keep that import from bootstrapping/relaunching a whole CLI for a DB test.
bootstrap = types.ModuleType('hermes_bootstrap')
def no_network(*args, **kwargs):
    raise AssertionError('Network is forbidden in synthetic DB verification')
bootstrap._happy_eyeballs_create_connection = no_network
sys.modules.setdefault('hermes_bootstrap', bootstrap)
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("hcv_turn_changes", Path(__file__).resolve().parents[1] / "source/usage-backend/turn_changes.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
sys.path.insert(0, str(Path(os.environ["LOCALAPPDATA"]) / "hermes/hermes-agent"))


class TurnChangesTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="hcv-synthetic-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.repo = self.root / "repo"
        self.repo.mkdir()
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True)
        self.home = self.root / "profile"
        self.home.mkdir()
        self.home_patch = patch.object(mod, "_home", return_value=self.home)
        self.home_patch.start()
        self.addCleanup(self.home_patch.stop)

    def captured(self, diff, *changes, cwd=None):
        def digest(data):
            return hashlib.sha256(data.encode()).hexdigest() if data is not None else None
        return {"version": 1, "cwd": str(cwd or self.repo), "cwdBackend": "local", "diff": diff,
                "files": [{"path": name, "operation": "add" if old is None else "delete" if new is None else "update",
                           "beforeSha256": digest(old), "afterSha256": digest(new)} for name, old, new in changes]}

    def batch(self, old, new, path="one.txt"):
        import difflib
        text = "".join(difflib.unified_diff(old.splitlines(True), new.splitlines(True),
                                            fromfile="a/" + path, tofile="b/" + path))
        result = mod.normalized_batch(text, str(self.repo), captured=self.captured(text, (path, old, new)))
        result.update(sourceRowId=path + old + new, savedPatch=text)
        return result

    def snapshot(self, batches):
        self.turn = {"id": "user-row-1", "batches": batches}
        self.read_patch = patch.object(mod, "_read_turns", return_value=[self.turn])
        self.read_patch.start()
        self.addCleanup(self.read_patch.stop)
        return mod.turn_changes("child", "parent")["turns"][0]

    def body(self, snapshot, action="undo"):
        return {**{key: snapshot[key] for key in ("scope", "snapshotId", "revision")},
                "sessionId": "child", "parentId": "parent", "action": action}

    def test_malformed_tool_entries_do_not_discard_valid_file_history(self):
        diff = "--- a/note.txt\n+++ b/note.txt\n@@ -1 +1 @@\n-before\n+after\n"
        rows = [
            {"role": "user", "id": 1},
            {"role": "assistant", "tool_calls": [
                None, "bad", {"id": [], "name": "bad"}, {"id": "bad", "function": "bad"},
                {"id": "p", "function": {"name": "patch"}},
            ]},
            {"role": "tool", "id": 2, "tool_call_id": "p", "content": {"diff": diff}},
            None, {"role": "assistant", "tool_calls": 42},
            {"role": "tool", "id": 3, "tool_call_id": [], "name": ["bad"]},
            {"role": "tool", "id": {}, "_tool_call_uid": ["bad"]},
        ]
        with patch.object(mod, "_is_human", return_value=True):
            turns = mod.collect_turns(rows, {})
        self.assertEqual(len(turns), 1)
        self.assertEqual([batch["savedPatch"] for batch in turns[0]["batches"]], [diff])

    def test_two_edits_same_path_reverse_in_order_and_reapply(self):
        first = self.batch("before\n", "middle\n")
        second = self.batch("middle\n", "after\n")
        (self.repo / "one.txt").write_bytes(b"after\n")
        snap = self.snapshot([first, second])
        self.assertEqual([{k:f[k] for k in ("path","added","removed")} for f in snap["files"]], [{"path": "one.txt", "added": 2, "removed": 2}])
        self.assertEqual(snap["files"][0]["unifiedDiff"], first["savedPatch"] + second["savedPatch"])
        result = mod.apply_turn_changes(self.body(snap))
        self.assertEqual(result["status"], "success")
        self.assertEqual((self.repo / "one.txt").read_text(), "before\n")
        with self.assertRaises(mod.HTTPException) as exc:
            mod.apply_turn_changes(self.body(snap))
        self.assertEqual(exc.exception.status_code, 409)
        refreshed = mod.turn_changes("child", "parent")["turns"][0]
        self.assertEqual(refreshed["nextAction"], "reapply")
        self.assertEqual(mod.apply_turn_changes(self.body(refreshed, "reapply"))["status"], "success")
        self.assertEqual((self.repo / "one.txt").read_text(), "after\n")

    def test_private_stage_ignores_any_repository_above_the_temp_directory(self):
        subdir = self.repo / "subdir"
        subdir.mkdir()
        target = subdir / "one.txt"
        target.write_bytes(b"after\n")
        text = self.batch("before\n", "after\n")["savedPatch"]
        capture = self.captured(text, ("one.txt", "before\n", "after\n"), cwd=subdir)
        batch = mod.normalized_batch(text, str(subdir), captured=capture)
        batch.update(sourceRowId="subdir-edit", savedPatch=text)
        snap = self.snapshot([batch])
        self.assertEqual(snap["files"][0]["path"], "subdir/one.txt")
        with patch.object(tempfile, "tempdir", str(self.repo)):
            outcome = mod.apply_turn_changes(self.body(snap))
            self.assertEqual(outcome["status"], "success")
            self.assertEqual(target.read_bytes(), b"before\n")
            current = mod.turn_changes("child", "parent")["turns"][0]
            self.assertEqual(mod.apply_turn_changes(self.body(current, "reapply"))["status"], "success")
            self.assertEqual(target.read_bytes(), b"after\n")

    def test_profile_change_while_reading_turns_does_not_relabel_saved_edits(self):
        turn = {"id": "turn", "batches": [self.batch("before\n", "after\n")]}
        def read(*args, **kwargs):
            mod._home.return_value = self.root / "other-profile"
            return [turn]
        with patch.object(mod, "_read_turns", side_effect=read), self.assertRaises(mod.HTTPException) as error:
            mod.turn_changes("child", "parent")
        self.assertEqual(error.exception.status_code, 409)

    def test_conflict_does_not_change_user_edit(self):
        batch = self.batch("before\n", "after\n")
        (self.repo / "one.txt").write_bytes(b"hand edit\n")
        snap = self.snapshot([batch])
        outcome = mod.apply_turn_changes(self.body(snap))
        self.assertEqual(outcome["status"], "failed")
        self.assertEqual(outcome["errorCode"], "conflict")
        self.assertEqual((self.repo / "one.txt").read_text(), "hand edit\n")

    def test_similar_blocks_and_manual_restore_are_not_shifted_by_git(self):
        target = self.repo / "one.txt"
        plain = "0\nA\nB\nC\nD\nE\nF\n7\n"
        edited = plain.replace("C\n", "C\nX\n")
        for index, (before, after) in enumerate(((plain + edited, edited * 2), (plain * 2, edited + plain))):
            with self.subTest(case=index):
                batch = self.batch(before, after)
                target.write_bytes(before.encode())
                snap = self.snapshot([batch])
                conflict = mod.apply_turn_changes(self.body(snap))
                self.assertEqual(conflict["errorCode"], "conflict")
                self.assertEqual(target.read_bytes(), before.encode())
                target.write_bytes(after.encode())
                snap = mod.turn_changes("child", "parent")["turns"][0]
                self.assertEqual(mod.apply_turn_changes(self.body(snap))["status"], "success")
                self.assertEqual(target.read_bytes(), before.encode())
                snap = mod.turn_changes("child", "parent")["turns"][0]
                target.write_bytes(after.encode())
                result = mod.apply_turn_changes(self.body(snap, "reapply"))
                self.assertEqual(result["errorCode"], "conflict")
                self.assertEqual(target.read_bytes(), after.encode())
                target.write_bytes(before.encode())
                snap = mod.turn_changes("child", "parent")["turns"][0]
                self.assertEqual(mod.apply_turn_changes(self.body(snap, "reapply"))["status"], "success")
                self.assertEqual(target.read_bytes(), after.encode())

    def test_change_during_final_publication_preserves_all_other_paths(self):
        paths = self.repo / "one.txt", self.repo / "two.txt"
        for path in paths:
            path.write_bytes(b"after\n")
        snap = self.snapshot([self.batch("before\n", "after\n", item.name) for item in paths])
        rename = Path.rename
        def race(path, dest):
            if path == paths[0]:
                path.write_bytes(b"hand edit between check and write\r\n")
            return rename(path, dest)
        with patch.object(Path, "rename", race):
            result = mod.apply_turn_changes(self.body(snap))
        self.assertEqual(result["errorCode"], "conflict")
        self.assertEqual(result["appliedPaths"], [])
        self.assertEqual([p.read_bytes() for p in paths], [b"hand edit between check and write\r\n", b"after\n"])
        self.assertFalse(list(self.repo.glob(".hcv-patch-*")))

    def test_file_creation_roundtrip_and_conflict_with_recreated_path(self):
        target = self.repo / "one.txt"
        data = b"created\r\nno terminal newline"
        diff = ("--- /dev/null\n+++ b/one.txt\n@@ -0,0 +1,2 @@\n"
                "+created\r\n+no terminal newline\n\\ No newline at end of file\n")
        batch = mod.normalized_batch(diff, str(self.repo), captured=self.captured(
            diff, ("one.txt", None, data.decode())))
        batch.update(sourceRowId="creation", savedPatch=diff)
        snap = self.snapshot([batch])
        target.write_bytes(data)
        self.assertEqual(mod.apply_turn_changes(self.body(snap))["status"], "success")
        self.assertFalse(target.exists())
        target.write_bytes(b"")
        snap = mod.turn_changes("child", "parent")["turns"][0]
        self.assertEqual(mod.apply_turn_changes(self.body(snap, "reapply"))["errorCode"], "conflict")
        self.assertEqual(target.read_bytes(), b"")
        target.unlink()
        snap = mod.turn_changes("child", "parent")["turns"][0]
        self.assertEqual(mod.apply_turn_changes(self.body(snap, "reapply"))["status"], "success")
        self.assertEqual(target.read_bytes(), data)

    def test_non_contiguous_steps_and_incorrect_final_digest_never_publish(self):
        target = self.repo / "one.txt"
        target.write_bytes(b"after\n")
        broken = self.snapshot([self.batch("before\n", "middle\n"), self.batch("different\n", "after\n")])
        self.assertFalse(broken["canApply"])
        with self.assertRaises(mod.HTTPException):
            mod.apply_turn_changes(self.body(broken))
        batch = self.batch("before\n", "after\n")
        batch["hashes"]["one.txt"] = ("0" * 64, hashlib.sha256(b"after\n").hexdigest())
        snap = self.snapshot([batch])
        with patch.object(mod, "_write_change", side_effect=AssertionError("Must not publish")):
            self.assertEqual(mod.apply_turn_changes(self.body(snap))["errorCode"], "conflict")
        self.assertEqual(target.read_bytes(), b"after\n")

    def test_git_root_is_revalidated_between_preflight_and_publication(self):
        target = self.repo / "one.txt"
        target.write_bytes(b"after\n")
        snap = self.snapshot([self.batch("before\n", "after\n")])
        with patch.object(mod, "_saved_patch_root", return_value=self.root):
            result = mod.apply_turn_changes(self.body(snap))
        self.assertEqual(result["errorCode"], "conflict")
        self.assertEqual(target.read_bytes(), b"after\n")

    def test_new_nested_repository_at_write_boundary_cancels_the_action(self):
        target = self.repo / "nested/one.txt"
        target.parent.mkdir()
        target.write_bytes(b"after\n")
        snap = self.snapshot([self.batch("before\n", "after\n", "nested/one.txt")])
        write = mod._write_change
        def switch_root(target, before, after, root):
            subprocess.run(["git", "init", "-q", str(target.parent)], check=True)
            return write(target, before, after, root)
        with patch.object(mod, "_write_change", side_effect=switch_root):
            self.assertEqual(mod.apply_turn_changes(self.body(snap))["errorCode"], "conflict")
        self.assertEqual(target.read_bytes(), b"after\n")
        self.assertFalse(list(target.parent.glob(".hcv-patch-*")))

    def test_one_selected_turn_does_not_query_each_older_repository(self):
        from hermes_state import SessionDB
        other = self.root / "other"
        other.mkdir()
        subprocess.run(["git", "init", "-q", str(other)], check=True)
        for folder in (self.repo, other):
            (folder / "one.txt").write_bytes(b"after\n")
        diff = self.batch("before\n", "after\n")["savedPatch"]
        for count in (1, 75):
            sid = f"session-{count}"
            with SessionDB(self.home / "state.db") as db:
                db.create_session(sid, "cli", profile_name="default", cwd=str(self.repo))
                for i in range(count):
                    cwd = self.repo if i == count - 1 else other
                    saved = self.captured(diff, ("one.txt", "before\n", "after\n"), cwd=cwd)
                    db.append_message(sid, "user", "Edit fixture", message_uid=f"{sid}-prompt-{i}")
                    db.append_message(sid, "tool", '{"verified":true}', tool_name="write_file",
                                      display_metadata={"hcv_file_changes": saved})
            snap = mod.turn_changes(sid, sid)["turns"][-1]
            body = {**self.body(snap), "sessionId": sid, "parentId": sid, "turnId": snap["turnId"]}
            with patch.object(mod, "_git", wraps=mod._git) as calls:
                self.assertEqual(mod.apply_turn_changes(body)["status"], "success")
            self.assertEqual(calls.call_count, 4)
            self.assertEqual([entry.args[0] for entry in calls.call_args_list if "rev-parse" in entry.args],
                             [str(self.repo)] * 3)
            with self.assertRaises(mod.HTTPException):
                mod.apply_turn_changes(body)
            self.assertEqual((self.repo / "one.txt").read_bytes(), b"before\n")
            self.assertEqual((other / "one.txt").read_bytes(), b"after\n")
            (self.repo / "one.txt").write_bytes(b"after\n")

    def test_one_state_connection_and_legacy_alias_collision(self):
        import sqlite3
        from contextlib import closing
        path = mod._state_file()
        path.parent.mkdir(parents=True)
        batch = self.batch("before\n", "after\n")
        history = [{"id": str(i), "batches": [batch], "owners": (["old", "new"], ["old", "new", "parent"])}
                   for i in range(200)]
        with closing(sqlite3.connect(path)) as db:
            db.execute("CREATE TABLE patch_state (id TEXT PRIMARY KEY,revision INTEGER,next_action TEXT,status TEXT,result TEXT)")
            for turn, sid in ((history[0], "old"), (history[0], "new"), (history[1], "new")):
                key = mod._digest(mod._snapshot_identity(turn, sid, "parent", legacy=True))
                db.execute("INSERT INTO patch_state VALUES(?,2,'reapply','ready',NULL)", (key,))
            db.commit()
        for count in (0, 1, 200):
            with patch.object(mod, "_read_turns", return_value=history[:count]), \
                 patch.object(mod.sqlite3, "connect", wraps=sqlite3.connect) as connections:
                values = mod.turn_changes("new", "parent")["turns"]
            self.assertEqual(len(values), count)
            self.assertEqual(connections.call_count, min(1, count))
            if count:
                self.assertEqual(values[0]["status"], "partial")
                self.assertFalse(values[0]["canApply"])
                self.assertFalse(values[0]["canReconcile"])
            if count > 1:
                self.assertEqual(values[1]["nextAction"], "reapply")
                self.assertEqual(values[1]["revision"], 2)
                self.assertTrue(all(v["status"] == "ready" and v["nextAction"] == "undo" for v in values[2:]))

    def test_maximum_history_and_utf8_byte_cap(self):
        from hermes_state import SessionDB
        with SessionDB(self.home / "state.db") as db:
            db.create_session("s", "cli", profile_name="default", cwd=str(self.repo))
        for count in (9999, 10000, 10001):
            rows = [{"role": "assistant", "content": "ok"}] * count
            def page(session_id, offset, limit, **kwargs):
                return rows[offset:offset + limit]
            with patch.object(SessionDB, "get_messages", side_effect=page), \
                 patch.object(SessionDB, "resolve_resume_session_id", return_value="s"), \
                 patch.object(SessionDB, "_resume_lineage_ids", return_value=["s"]), \
                 patch.object(SessionDB, "get_session", return_value={"id": "s"}):
                if count <= 10000:
                    self.assertEqual(mod._read_turns("s", "s"), [])
                else:
                    with self.assertRaises(mod.HTTPException) as error:
                        mod._read_turns("s", "s")
                    self.assertEqual(error.exception.status_code, 413)
                rows = [{"role": "assistant", "content": "ю" * 513}]
                with patch.object(mod, "_LIMIT", 256), self.assertRaises(mod.HTTPException) as error:
                    mod._read_turns("s", "s")
                self.assertEqual(error.exception.status_code, 413)

    def test_multifile_first_touched_order_and_counts(self):
        one = self.batch("old\n", "new\n", "z.txt")
        two = self.batch("first\n", "second\n", "a.txt")
        text = one["patch"] + two["patch"]
        combined = mod.normalized_batch(text, str(self.repo), captured=self.captured(
            text, ("z.txt", "old\n", "new\n"), ("a.txt", "first\n", "second\n")))
        combined.update(sourceRowId="tool-result", savedPatch=one["patch"] + two["patch"])
        (self.repo / "z.txt").write_bytes(b"new\n")
        (self.repo / "a.txt").write_bytes(b"second\n")
        snap = self.snapshot([combined])
        self.assertEqual([f["path"] for f in snap["files"]], ["z.txt", "a.txt"])
        self.assertEqual(mod.apply_turn_changes(self.body(snap))["status"], "success")
        self.assertEqual((self.repo / "z.txt").read_text(), "old\n")
        self.assertEqual((self.repo / "a.txt").read_text(), "first\n")

    def test_scope_snapshot_and_revision_bound(self):
        batch = self.batch("before\n", "after\n")
        (self.repo / "one.txt").write_bytes(b"after\n")
        snap = self.snapshot([batch])
        for field, value in [("scope", "foreign"), ("snapshotId", "foreign"), ("revision", 12)]:
            body = self.body(snap)
            body[field] = value
            with self.assertRaises(mod.HTTPException) as exc:
                mod.apply_turn_changes(body)
            self.assertEqual(exc.exception.status_code, 409)
        self.assertEqual((self.repo / "one.txt").read_text(), "after\n")

    def test_conflict_preflights_all_paths_before_any_publication(self):
        old = self.batch("first\n", "middle\n")
        new = self.batch("middle\n", "after\n")
        broken = self.batch("original\n", "changed\n", "two.txt")
        (self.repo / "one.txt").write_bytes(b"after\n")
        (self.repo / "two.txt").write_bytes(b"manual\n")
        snap = self.snapshot([old, broken, new])
        result = mod.apply_turn_changes(self.body(snap))
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["appliedPaths"], [])
        self.assertTrue(result["retryable"])
        self.assertEqual((self.repo / "one.txt").read_bytes(), b"after\n")
        self.assertEqual((self.repo / "two.txt").read_bytes(), b"manual\n")

    def test_partial_fences_following_duplicate(self):
        old = self.batch("first\n", "middle\n")
        new = self.batch("middle\n", "after\n")
        second = self.batch("original\n", "changed\n", "two.txt")
        (self.repo / "one.txt").write_bytes(b"after\n")
        (self.repo / "two.txt").write_bytes(b"changed\n")
        snap = self.snapshot([old, second, new])
        write = mod._write_change
        def fail_second(target, *versions):
            if target.name == "two.txt":
                raise OSError("Interruption between writes")
            return write(target, *versions)
        with patch.object(mod, "_write_change", side_effect=fail_second):
            result = mod.apply_turn_changes(self.body(snap))
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["appliedPaths"], ["one.txt"])
        self.assertEqual((self.repo / "one.txt").read_bytes(), b"first\n")
        fresh = mod.turn_changes("child", "parent")["turns"][0]
        self.assertEqual(fresh["status"], "partial")
        self.assertFalse(fresh["canApply"])
        with self.assertRaises(mod.HTTPException):
            mod.apply_turn_changes(self.body(fresh))
        self.assertEqual((self.repo / "one.txt").read_bytes(), b"first\n")
        self.assertEqual((self.repo / "two.txt").read_bytes(), b"changed\n")

    def test_reapply_survives_compression_and_migrates_legacy_state(self):
        from hermes_state import SessionDB
        batch = self.batch("before\n", "after\n")
        captured = self.captured(batch["savedPatch"], ("one.txt", "before\n", "after\n"))
        target = self.repo / "one.txt"
        target.write_bytes(b"after\n")
        with SessionDB(self.home / "state.db") as db:
            db.create_session("start", "cli", profile_name="default", cwd=str(self.repo))
            db.end_session("start", "compression")
            db.create_session("tip1", "cli", profile_name="default", parent_session_id="start", cwd=str(self.repo))
            db.append_message("tip1", "user", "Edit fixture", message_uid="fixture-prompt")
            db.append_message("tip1", "tool", '{"verified":true}', tool_name="write_file",
                display_metadata={"hcv_file_changes": captured})
            db.append_message("tip1", "assistant", "Fixture edited")

        # Simulate an Undo recorded by a version that used the requested tip id.
        turn = mod._read_turns("tip1", "tip1")[0]
        legacy = {k: v for k, v in turn.items() if k != "owners"}
        with patch.object(mod, "_read_turns", return_value=[legacy]):
            initial = mod.turn_changes("tip1", "tip1")["turns"][0]
            action = {**self.body(initial), "sessionId": "tip1", "parentId": "tip1"}
            self.assertEqual(mod.apply_turn_changes(action)["status"], "success")
        self.assertEqual(target.read_bytes(), b"before\n")

        with SessionDB(self.home / "state.db") as db:
            db.end_session("tip1", "compression")
            db.create_session("tip2", "cli", profile_name="default", parent_session_id="tip1", cwd=str(self.repo))
            db.append_message("tip2", "user", "Follow up")
            self.assertEqual(db.resolve_resume_session_id("start"), "tip2")

        current = mod.turn_changes("tip2", "tip2")["turns"][0]
        self.assertEqual(current["nextAction"], "reapply")
        self.assertEqual(current["revision"], 1)
        self.assertEqual(mod.turn_changes("tip1", "tip1")["turns"][0]["snapshotId"], current["snapshotId"])
        action = {**self.body(current, "reapply"), "sessionId": "tip2", "parentId": "tip2"}
        self.assertEqual(mod.apply_turn_changes(action)["status"], "success")
        self.assertEqual(target.read_bytes(), b"after\n")
        from contextlib import closing
        import sqlite3
        with closing(sqlite3.connect(mod._state_file())) as db:
            self.assertEqual(db.execute("SELECT id,revision FROM patch_state").fetchall(),
                             [(current["snapshotId"], 2)])

    def test_paths_no_parent_git_or_links(self):
        patch_text = "--- a/../outside.txt\n+++ b/../outside.txt\n@@ -1 +1 @@\n-before\n+after\n"
        with self.assertRaises(ValueError):
            mod.normalized_batch(patch_text, str(self.repo))
        patch_text = "--- a/one.txt\n+++ b/one.txt\n@@ -1 +1 @@\n-before\n+after\n"
        self.assertIsNone(mod.normalized_batch(patch_text, None)["patch"])

    def test_hunk_file_content_not_interpreted_as_header(self):
        text = "--- a/one.txt\n+++ b/one.txt\n@@ -1 +1 @@\n---- a/not-a-file\n++++ b/not-a-file\n"
        files = mod.patch_files(text)
        self.assertEqual(len(files), 1)
        self.assertEqual((files[0]["added"], files[0]["removed"]), (1, 1))

    def test_real_native_db_saved_patch_parent_proof_and_display_sidecar(self):
        from hermes_state import SessionDB
        batch = self.batch("before\n", "after\n")
        captured = self.captured(batch["savedPatch"], ("one.txt", "before\n", "after\n"))
        with SessionDB(self.home / "state.db") as db:
            db.create_session("parent", "cli", profile_name="default", cwd=str(self.repo))
            db.create_session("child", "cli", parent_session_id="parent", profile_name="default", cwd=str(self.repo))
            db.create_session("foreign", "cli", profile_name="default", cwd=str(self.repo))
            db.append_message("child", "user", "Edit fixture", message_uid="fixture-prompt-uid")
            db.append_message("child", "assistant", None,
                tool_calls=[{"id": "repeat-provider-id", "function": {"name": "write_file", "arguments": json.dumps({"path": "one.txt", "content": "after\n"})}}])
            db.append_message("child", "tool", json.dumps({"bytes_written": 6, "verified": True}),
                tool_name="write_file", tool_call_id="repeat-provider-id",
                display_metadata={"hcv_file_changes": captured})
            db.append_message("child", "assistant", "Fixture edited")
        (self.repo / "one.txt").write_bytes(b"after\n")
        result = mod.turn_changes("child", "parent")
        self.assertEqual(len(result["turns"]), 1)
        snapshot = result["turns"][0]
        self.assertEqual(snapshot["turnId"], "fixture-prompt-uid")
        self.assertTrue(snapshot["canApply"])
        self.assertEqual([{k:f[k] for k in ("path","added","removed")} for f in snapshot["files"]], [{"path": "one.txt", "added": 1, "removed": 1}])
        self.assertIn("-before\n+after\n", snapshot["files"][0]["unifiedDiff"])
        with self.assertRaises(mod.HTTPException) as error:
            mod.turn_changes("child", "foreign")
        self.assertEqual(error.exception.status_code, 404)
        self.assertEqual(mod.apply_turn_changes(self.body(snapshot))["status"], "success")
        self.assertEqual((self.repo / "one.txt").read_text(), "before\n")

    def test_history_reuses_git_root_only_within_one_request(self):
        from hermes_state import SessionDB

        subdir = self.repo / "sub"
        subdir.mkdir()
        edits = ((self.repo, "first.txt"), (subdir, "nested.txt"), (self.repo, "last.txt"))
        with SessionDB(self.home / "state.db") as db:
            db.create_session("parent", "cli", profile_name="default", cwd=str(self.repo))
            db.create_session("child", "cli", parent_session_id="parent", profile_name="default", cwd=str(self.repo))
            db.append_message("child", "user", "Edit fixtures", message_uid="fixture-prompt-uids")
            for index, (cwd, name) in enumerate(edits):
                call_id = f"tool-edit-{index}"
                db.append_message("child", "assistant", None, tool_calls=[
                    {"id": call_id, "function": {"name": "write_file", "arguments": "{}"}},
                ])
                saved_patch = f"--- a/{name}\n+++ b/{name}\n@@ -1 +1 @@\n-before\n+after\n"
                captured = self.captured(saved_patch, (name, "before\n", "after\n"), cwd=cwd)
                db.append_message("child", "tool", json.dumps({"success": True}),
                                  tool_name="write_file", tool_call_id=call_id,
                                  display_metadata={"hcv_file_changes": captured})
                (cwd / name).write_bytes(b"after\n")

        with patch.object(mod, "_git", wraps=mod._git) as git:
            snapshot = mod.turn_changes("child", "parent")["turns"][0]
        self.assertTrue(snapshot["canApply"])
        self.assertEqual([file["path"] for file in snapshot["files"]],
                         ["first.txt", "sub/nested.txt", "last.txt"])
        self.assertEqual([call.args for call in git.call_args_list], [
            (str(cwd), "rev-parse", "--show-toplevel") for cwd in (self.repo, subdir)
        ])

        missing = subprocess.CompletedProcess([], 128, "", "")
        with patch.object(mod, "_git", return_value=missing) as git:
            refreshed = mod.turn_changes("child", "parent")["turns"][0]
            self.assertFalse(refreshed["canApply"])
            self.assertEqual(git.call_count, 2)
            git.reset_mock()
            with self.assertRaises(mod.HTTPException) as error:
                mod.apply_turn_changes(self.body(snapshot))
            self.assertEqual(error.exception.status_code, 409)
            self.assertEqual([call.args for call in git.call_args_list], [
                (str(cwd), "rev-parse", "--show-toplevel") for cwd in (self.repo, subdir)
            ])
        self.assertTrue(all((cwd / name).read_bytes() == b"after\n" for cwd, name in edits))


class FileCaptureTest(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("capture", Path(__file__).resolve().parents[1] / "source/hermes-timeline/file_capture.py")
        self.capture = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.capture)
        temp = tempfile.TemporaryDirectory(prefix="hcv-capture-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.repo = self.root / "repo"
        self.repo.mkdir()
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True)
        self.target = self.repo / "fixture.txt"

    def after(self, before, content):
        from types import SimpleNamespace
        import hashlib
        self.target.write_bytes(content)
        result = SimpleNamespace(error=None, verified=True, _content_sha256=hashlib.sha256(content).hexdigest())
        return self.capture.capture_after({"path": str(self.target), "before": before, "cwd": str(self.repo)}, result)

    def test_new_file_capture_reverse_removes_file_and_reapply_recreates(self):
        snapshot = self.after(None, b"fixture without final newline")
        self.assertEqual(snapshot["files"][0]["operation"], "add")
        self.assertIn("\\ No newline at end of file", snapshot["diff"])
        batch = mod.normalized_batch(snapshot["diff"], str(self.repo))
        for action in ("--reverse", None):
            args = ["apply", "--check", "-p1"] + ([action] if action else [])
            result = mod._git(self.repo, *args, input=batch["patch"])
            self.assertEqual(result.returncode, 0, result.stderr)
            args.remove("--check")
            self.assertEqual(mod._git(self.repo, *args, input=batch["patch"]).returncode, 0)
            self.assertEqual(self.target.exists(), action is None)
        self.assertEqual(self.target.read_bytes(), b"fixture without final newline")

    def test_bom_crlf_saved_bytes_restore_exactly(self):
        before, after = b"\xef\xbb\xbfbefore\r\n", b"\xef\xbb\xbfafter\r\n"
        snapshot = self.after(before, after)
        batch = mod.normalized_batch(snapshot["diff"], str(self.repo))
        result = mod._git(self.repo, "apply", "--reverse", "-p1", input=batch["patch"])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.target.read_bytes(), before)

    def test_git_lines_keep_non_lf_separators_inside_file_content(self):
        for separator in (b"\x0b", b"\x0c", b"\r", "\u2028".encode()):
            with self.subTest(separator=separator):
                before, after = b"first" + separator + b"before\n", b"first" + separator + b"after\n"
                snapshot = self.after(before, after)
                batch = mod.normalized_batch(snapshot["diff"], str(self.repo))
                result = mod._git(self.repo, "apply", "--reverse", "-p1", input=batch["patch"])
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.target.read_bytes(), before)
                result = mod._git(self.repo, "apply", "-p1", input=batch["patch"])
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.target.read_bytes(), after)

    def test_partial_patch_shows_only_verified_writes_and_allows_undo_and_reapply(self):
        from tools.file_operations_common import PatchResult
        before, after = b"before\n", b"after\n"
        self.target.write_bytes(after)
        failed = self.repo / "unchanged.txt"
        failed.write_bytes(before)
        result = PatchResult(success=False, error="Second operation failed", files_modified=[str(self.target)],
                             diff="--- a/unchanged.txt\n+++ b/unchanged.txt\n@@ -1 +1 @@\n-before\n+failed\n",
                             _writes=[(str(self.target), hashlib.sha256(before).hexdigest(),
                                       hashlib.sha256(after).hexdigest())])
        edits = self.capture.capture_patch({str(self.target): before, str(failed): before}, result)
        value = self.capture.decorate_result(json.dumps(result.to_dict()), edits=edits)
        row = {"id": 2, "role": "tool", "tool_name": "patch", "is_error": True, "content": str(value),
               "display_metadata": {"hcv_timeline": {"version": 1, "cwdBackend": "local", "cwd": str(self.repo)}}}
        rows = [{"id": 1, "role": "user"}, row]
        with patch.object(mod, "_is_human", return_value=True):
            self.assertEqual(mod.collect_turns(rows, {}), [])
            self.capture.attach(row, value)
            turns = mod.collect_turns(rows, {})
        self.assertEqual(len(turns), 1)
        with patch.object(mod, "_read_turns", return_value=turns), patch.object(mod, "_home", return_value=self.root):
            for action, expected in (("undo", before), ("reapply", after)):
                card = mod.turn_changes("chat", "chat")["turns"][0]
                self.assertEqual([f["path"] for f in card["files"]], [self.target.name])
                self.assertEqual(card["nextAction"], action)
                request = {key: card[key] for key in ("scope", "snapshotId", "revision")}
                status = mod.apply_turn_changes({**request, "sessionId": "chat", "parentId": "chat", "action": action})
                self.assertEqual(status["status"], "success")
                self.assertEqual(self.target.read_bytes(), expected)
                self.assertEqual(failed.read_bytes(), before)

    def test_native_patch_metadata_uses_verified_edits_and_local_occurrence_cwd(self):
        from types import SimpleNamespace
        self.target.write_bytes(b"after\n")
        verified = SimpleNamespace(_writes=[(str(self.target), hashlib.sha256(b"before\n").hexdigest(),
                                               hashlib.sha256(b"after\n").hexdigest())], files_deleted=[])
        edits = self.capture.capture_patch({str(self.target): b"before\n"}, verified)
        value = self.capture.decorate_result("model response", edits=edits)
        for backend in ("local", "ssh"):
            message = {"content": str(value), "display_metadata": {
                "hcv_timeline": {"version": 1, "cwdBackend": backend, "cwd": str(self.repo)}}}
            self.capture.attach(message, value)
            self.assertEqual(message["content"], "model response")
            if backend == "local":
                proof = message["display_metadata"]["hcv_file_changes"]
                batch = mod.normalized_batch(proof["diff"], str(self.repo), captured=proof)
                self.assertEqual(batch["hashes"]["fixture.txt"],
                                 tuple(hashlib.sha256(data).hexdigest() for data in (b"before\n", b"after\n")))
            else:
                self.assertNotIn("hcv_file_changes", message["display_metadata"])

    def test_snapshot_is_private_string_attribute_and_native_metadata(self):
        snapshot = self.after(b"before\n", b"after\n")
        raw = '{"bytes_written":6,"verified":true}'
        decorated = self.capture.decorate_result(raw, snapshot)
        self.assertIsInstance(decorated, str)
        self.assertEqual(str(decorated), raw)
        self.assertEqual(json.dumps(decorated), json.dumps(raw))
        message = {"content": decorated, "display_metadata": {"hcv_tool_display": {"keep": "unchanged"}}}
        self.capture.attach(message, decorated)
        self.assertEqual(message["display_metadata"]["hcv_file_changes"], snapshot)
        self.assertEqual(message["display_metadata"]["hcv_tool_display"], {"keep": "unchanged"})
        self.assertEqual(json.loads(message["content"]), json.loads(raw))

    def test_failed_unverified_or_oversized_capture_unavailable(self):
        from types import SimpleNamespace
        self.target.write_bytes(b"after\n")
        before = {"path": str(self.target), "before": b"before\n", "cwd": str(self.repo)}
        self.assertIsNone(self.capture.capture_after(before, SimpleNamespace(error="failure", verified=True)))
        self.assertIsNone(self.capture.capture_after(before, SimpleNamespace(error=None, verified=False)))
        self.assertIsNone(self.capture.capture_after(before, SimpleNamespace(error=None, verified=True, _content_sha256="wrong")))

    def test_real_write_function_candidate_preserves_json_and_captures_under_the_write_lock(self):
        import hashlib
        import threading
        from types import SimpleNamespace
        lock = threading.RLock()
        positions = []
        @contextmanager
        def lock_path(_path):
            with lock:
                positions.append('enter')
                try:
                    yield
                finally:
                    positions.append('exit')
        class Ops:
            env = None
            def write_file(inner, path, content):
                positions.append('write')
                self.assertEqual(positions[0], 'enter')
                self.assertNotIn('exit', positions)
                data = content.encode('utf-8')
                Path(path).write_bytes(data)
                return SimpleNamespace(error=None, verified=True, _content_sha256=hashlib.sha256(data).hexdigest(),
                                       to_dict=lambda: {"bytes_written": len(data), "verified": True})
        ops = Ops()
        import runpy
        stage = Path(__file__).resolve().parents[1] / 'scripts/stage-hermes-timeline.py'
        _, pinned = runpy.run_path(str(stage))['candidates']()
        source = pinned['tools/file_tools.py'].decode('utf8')
        fn = next(node for node in ast.parse(source).body if isinstance(node, ast.FunctionDef) and node.name == 'write_file_tool')
        scope = {'Path': Path, 'json': json, 'ExitStack': ExitStack, 'file_state': SimpleNamespace(lock_path=lock_path),
                 '_resolve_or_none': lambda path, task: path, '_get_file_ops': lambda task: ops,
                 '_stale_overwrite_blocker': lambda *args: None, '_edit_warnings': lambda *args: [],
                 '_whole_file_rewrite_hint': lambda *args: None, '_is_internal_file_tool_content': lambda *args: False,
                 '_mark_full_write_baseline': lambda *args: None, '_note_edited': lambda *args: None,
                 '_update_read_timestamp': lambda *args: None, '_is_expected_write_exception': lambda exc: False,
                 'logger': SimpleNamespace(debug=lambda *args, **kwargs: None, error=lambda *args, **kwargs: None),
                 'tool_error': lambda value: json.dumps({'error': value})}
        for key in ['_check_sensitive_path', '_check_binary_document_write', '_check_protected_instruction_write',
                    '_check_approval_required_write', '_check_cross_profile_path']:
            scope[key] = lambda *args, **kwargs: None
        exec(compile(ast.Module(body=[fn], type_ignores=[]), 'native-file-tools-candidate', 'exec'), scope)
        stub_tools = types.ModuleType('tools')
        stub_tools.__path__ = []
        stub_tools.hcv_file_changes = self.capture
        file_tools = types.ModuleType('tools.file_tools')
        file_tools._file_ops_uses_host_paths = lambda file_ops: file_ops.env is None
        paths = types.ModuleType('tools.file_tools_paths')
        paths._authoritative_workspace_root = lambda task: str(self.repo)
        self.target.write_bytes(b'before\n')
        with patch.dict(sys.modules, {'tools': stub_tools, 'tools.hcv_file_changes': self.capture,
                                     'tools.file_tools': file_tools, 'tools.file_tools_paths': paths}):
            result = scope['write_file_tool'](str(self.target), 'after\n', task_id='fixture-task')
        self.assertEqual(positions, ['enter', 'write', 'exit'])
        self.assertEqual(json.loads(result), {'bytes_written': 6, 'verified': True,
                                             'resolved_path': str(self.target), 'files_modified': [str(self.target)]})
        self.assertEqual(self.target.read_bytes(), b'after\n')
        snapshot = result._hcv_file_changes
        self.assertIn('-before\n+after\n', snapshot['diff'])
        self.assertEqual(snapshot['cwd'], str(self.repo))


if __name__ == "__main__":
    unittest.main(verbosity=2)
