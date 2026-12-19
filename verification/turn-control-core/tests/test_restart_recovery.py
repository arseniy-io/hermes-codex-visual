"""Exercise a hard exit immediately after each durable tree write on a disposable DB."""
import asyncio
from pathlib import Path
import os
import subprocess
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from staged import mount
    mount()
    sys.path.insert(0, str(Path(os.environ["LOCALAPPDATA"]) / "hermes/hermes-agent"))

from gateway import hcv_tree_owner as owner
from gateway.session_authority import LiveSession, SessionAuthority
from gateway.session_contract import SessionActor, SessionRef
from hermes_constants import hermes_home_key
from hermes_state import SessionDB
import hermes_state_runtime as rt
from tui_gateway.hcv_stop_tree import TreeControl


def _open(home, label):
    db = SessionDB(db_path=home / "state.db")
    epoch = rt.begin_runtime_epoch(db, instance_id=label)
    runner = SimpleNamespace(_draining=False)
    authority = SessionAuthority(runner, profile_id=hermes_home_key(home), instance_id=label, db=db, epoch=epoch)
    runner.session_authority = authority
    authority.sessions["root"] = LiveSession(source=None, route="agent:fixture:root")
    actor = SessionActor("human", authority.profile_id, frozenset({"session:read", "session:control", "session:submit"}), label)
    return SimpleNamespace(authority=authority, actor=actor), SessionRef(authority.profile_id, "root")


def _add(a, name, text=None):
    return rt.admit_session_input(a.db, epoch=a.epoch, principal_id="human", session_id="root",
                                  request_id=name, payload={"text": text or name})


def _crash(home, point):
    connection, ref = _open(home, "before")
    a = connection.authority
    a.db.create_session("root", source="tui")
    a.db.append_messages_batch("root", [{"role": "user", "content": "ORIGINAL_TASK"}])
    _add(a, "original")
    current = rt.claim_session_input(a.db, epoch=a.epoch, session_id="root")
    _add(a, "first")
    _add(a, "second")
    store = owner._store(a)
    durable_write = store.write

    def write(value):
        durable_write(value)
        label = "resuming-children" if value.get("children_resumed") and value["state"] == "resuming" else value["state"]
        if label == point:
            os._exit(47)

    store.write = write

    class Adapter:
        human_revision = owner.human_revision(a, "root")

        def generation(self):
            return {"admission_id": current["admission_id"], "generation": current["generation"]}
        def tip(self):
            return {"stored_id": "root", "human_sequence": self.human_revision}
        def _process_owners(self, cp): return {"root", "owned-task"}
        def snapshot(self): return []
        def fence(self, cp): pass
        def unfence(self, cp): pass
        def root_running(self): return False
        def stop_processes(self, cp): return []
        def reconcile(self, cp): pass
        def signal(self, cp):
            rt.settle_session_input(a.db, epoch=a.epoch, admission_id=current["admission_id"],
                                    generation=current["generation"], outcome="interrupted")
        def remaining(self, cp): return [{"kind": "root"}] if point == "timeout" else []
        def resume_children(self, cp):
            (home / "child-started").write_text("one", encoding="utf-8")
            return [{"stored_id": "child"}]
        def resume_root(self, cp):
            (home / "root-started").write_text("one", encoding="utf-8")
            return {"accepted": True, "request_id": current["admission_id"]}

    control = TreeControl(store, Adapter())
    scope = owner._owner(a, "root")
    saved = control.stop(scope, timeout=0)
    current = rt.claim_session_input(a.db, epoch=a.epoch, session_id="root")
    assert current["request_id"] == "first"
    control.resume(scope, saved["checkpoint_id"])
    raise AssertionError("crash point not reached")


async def _reopen(home, point):
    connection, ref = _open(home, "after")
    a = connection.authority
    try:
        rt.recover_session_inputs(a.db, epoch=a.epoch)
        cp = owner._read(a, "root")
        params = {"checkpoint_id": cp["checkpoint_id"]}
        pending = lambda: rt.list_session_admissions(a.db, session_id="root")
        queued = lambda: [r["request_id"] for r in pending() if r["status"] == "queued"]
        expected = ["second"] if point.startswith("resum") else ["first", "second"]
        assert queued() == expected
        for row in pending():
            if row["status"] == "unknown":
                if point != "resumed":
                    status = await owner.tree_status(connection, ref, params)
                    assert status["remaining"] == [{"kind": "resolve_unknown"}], status
                    assert await a._claim_with_retry(ref, a.sessions["root"]) is None
                # Deliberate native operator acknowledgement. Never requeue the lost run.
                rt.resolve_unknown_session_input(a.db, epoch=a.epoch, admission_id=row["admission_id"],
                                                 generation=row["generation"])
        if point == "timeout":
            # A matching active process must prevent confirmation after the restart.
            from tools.process_registry import process_registry
            def active(task_id, **kwargs):
                return [{"status": "running", "session_id": "alive"}] if task_id == "owned-task" else []
            with patch.object(process_registry, "list_sessions", side_effect=active), \
                 patch.object(process_registry, "get", return_value=SimpleNamespace(profile_home=a.profile_id)):
                assert (await owner.tree_status(connection, ref, params))["state"] == "timeout"
                assert await a._claim_with_retry(ref, a.sessions["root"]) is None
        for _ in range(2):
            result = await owner.tree_status(connection, ref, params)
            target = "resumed" if point == "resumed" else "recovery" if point.startswith("resuming") else "stopped"
            assert result["state"] == target, (point, result)
            if point != "resumed":
                assert await a._claim_with_retry(ref, a.sessions["root"]) is None
            assert queued() == expected
        if point.startswith("resuming"):
            try:
                await owner.continue_tree(connection, ref, params)
            except rt.RuntimeStoreError as exc:
                assert exc.reason == "tree_control_unconfirmed"
            else:
                raise AssertionError("unconfirmed resume was replayed")
            with patch.object(a, "_schedule") as schedule:
                async with owner.user_submission_scope(connection, ref) as receipt:
                    receipt["value"] = SimpleNamespace(sequence=_add(a, "original")["seq"])
                assert owner.claim_paused(a, ref) and not schedule.called
                async with owner.user_submission_scope(connection, ref) as receipt:
                    receipt["value"] = SimpleNamespace(sequence=_add(a, "fresh")["seq"])
                    assert owner.claim_paused(a, ref)
                assert not owner.claim_paused(a, ref)
                schedule.assert_called_once_with(ref)
                assert queued() == [*expected, "fresh"]
        elif point == "resumed":
            assert (await owner.continue_tree(connection, ref, params))["state"] == "resumed"
        all_rows = rt.list_session_admissions(a.db, session_id="root", pending_only=False)
        assert [row["request_id"] for row in all_rows] == ["original", "first", "second"] + (
            ["fresh"] if point.startswith("resuming") else [])
        assert (home / "child-started").exists() == (point in {"resuming-children", "resumed"})
        assert (home / "root-started").exists() == (point == "resumed")
        assert [row["content"] for row in a.db.get_messages("root")] == ["ORIGINAL_TASK"]
    finally:
        a.db.close()


def test_hard_exit_each_checkpoint_preserves_queue_and_does_not_repeat():
    for point in ("stopping", "timeout", "stopped", "resuming", "resuming-children", "resumed"):
        with tempfile.TemporaryDirectory(prefix="hcv-restart-") as directory:
            child = subprocess.run([sys.executable, "-B", __file__, directory, point],
                                   env=dict(os.environ, HERMES_HOME=directory), timeout=30,
                                   capture_output=True, text=True, encoding="utf-8", errors="replace")
            assert child.returncode == 47, (point, child.stdout, child.stderr)
            asyncio.run(_reopen(Path(directory), point))
            print("Restart checked", point, flush=True)


if __name__ == "__main__":
    _crash(Path(sys.argv[1]), sys.argv[2])
