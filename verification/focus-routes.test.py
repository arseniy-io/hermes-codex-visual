"""Verify the documented Focus routes and the evidence required by the release queue."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import re
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
MAP = Path(os.environ.get("HCV_TEST_CODE_MAP", ROOT / "CODE_MAP.md"))
SPEC = ROOT / "verification/sandbox.spec.mjs"
spec = importlib.util.spec_from_file_location("workflow", ROOT / "scripts/release_workflow.py")
workflow = importlib.util.module_from_spec(spec)
spec.loader.exec_module(workflow)


class FocusRoutes(unittest.TestCase):
    def test_registered_branches_exist_and_have_only_one_evidence_type(self):
        names = workflow.focus_names(SPEC)
        json_checks, images = set(workflow.BRANCH_JSON), set(workflow.BRANCH_IMAGES)
        self.assertFalse(json_checks & images)
        self.assertFalse((json_checks | images) - names)
        self.assertTrue({"turn-control", "personal-queue", "chat-approval", "agent-legacy"} <= json_checks)
        self.assertNotEqual(workflow.BRANCH_JSON["agent-legacy"], workflow.BRANCH_JSON["agent-lifecycle"])

    @unittest.skipUnless(MAP.is_file(), "CODE_MAP.md is not included in this isolated build")
    def test_documented_checks_match_sandbox_and_both_registries(self):
        names = workflow.focus_names(SPEC)
        registered = set(workflow.BRANCH_JSON) | set(workflow.BRANCH_IMAGES)
        rows = [line.strip("|").split("|") for line in MAP.read_text(encoding="utf-8").splitlines()
                if line.startswith("| ")]
        header = [item.strip() for item in rows[0]]
        self.assertEqual(header[-3:], ["Целевая проверка", "Только локально", "Для очереди"])
        self.assertGreater(len(rows), 2)
        seen, local_only = set(), []
        for row in rows[2:]:
            with self.subTest(detail=row[0].strip()):
                self.assertEqual(len(row), len(header))
                checks, local, queue = [entry.strip() for entry in row[-3:]]
                # The only non-scenario lowercase token is the Chromium frames field.
                listed = set(re.findall(r"`([a-z][a-z0-9-]*)`", checks)) - {"frames"}
                self.assertFalse(listed - names, "unknown Focus name in code map")
                seen.update(listed)
                expected = lambda values: ", ".join("`" + name + "`" for name in sorted(values))
                self.assertEqual(local, expected(listed - registered) or "-")
                fallback = "Нет отдельного результата" if listed else "Проверка без Hermes"
                self.assertEqual(queue, expected(listed & registered) or fallback)
                if listed and not listed & registered:
                    local_only.append(local)
        self.assertTrue({"turn-control", "personal-queue", "chat-approval", "agent-legacy"} <= seen)
        print(f"Sandbox {len(names)}, registered {len(registered)}, mapped {len(seen)}, "
              f"mapped for submission {len(seen & registered)}, mapped for local use {len(seen - registered)}")
        print("Rows with only local diagnostics:", local_only)


class BranchEvidence(unittest.TestCase):
    version = "release-" + "0" * 32 + "-1"
    module = "a" * 64

    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="hcv-focus-evidence-")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        (self.root / "evidence").mkdir()
        names = (workflow.TURN_CONTROL_MANIFEST, "source/hermes-approval/preview.py")
        self.members = {name: (ROOT / name).read_bytes() for name in names}
        for name in ("agent_receipts.py", "timeline.py", "dashboard/plugin_api.py"):
            self.members[name] = (ROOT / "source/usage-backend" / name).read_bytes()
        path = self.root / workflow.TURN_CONTROL_MANIFEST
        path.parent.mkdir(parents=True)
        path.write_bytes(self.members[workflow.TURN_CONTROL_MANIFEST])
        manifest = json.loads(path.read_bytes())
        self.pins = {name: item["candidate"] for name, item in manifest["files"].items()}
        self.pins.update({item["target"]: item["candidate"] for item in manifest["helpers"]})

    def imports(self, *modules):
        return [{"module": module, "sha256": self.pins[module.replace(".", "/") + ".py"]} for module in modules]

    def submit(self, focus, result, *, wrong_backend=False):
        backend = workflow.branch_backend_hash(focus, self.members)
        self.assertIsNotNone(backend)
        proof = {**result, "moduleSha256": self.module, "backendSha256": "e" * 64 if wrong_backend else backend}
        output = self.root / "evidence" / (self.version + "-" + workflow.BRANCH_JSON[focus])
        output.write_text(json.dumps(proof), encoding="utf-8")
        return workflow.branch_evidence(self.root, focus, self.version, self.module, backend)

    def verify(self, focus, result):
        self.assertTrue(self.submit(focus, result)["confirmed"])
        with self.assertRaises(workflow.WorkflowError):
            self.submit(focus, result, wrong_backend=True)
        with self.assertRaises(workflow.WorkflowError):
            self.submit(focus, {})

    def test_lifecycle_and_invented_names_cannot_prove_saved_history(self):
        lifecycle = {"starts": 3, "completions": 3, "panelNamesMatch": True}
        with self.assertRaises(workflow.WorkflowError):
            self.submit("agent-legacy", lifecycle)
        saved = {"actualStoredReceipts": 2, "receiptRowIds": [11, 22], "childIdentityFromModelConfig": True,
                 "unnamedHistoryRetainsNoInventedName": True, "stableCanonicalChildAvatars": True,
                 "nativeAncestryRpcAndRawChildTranscript": True, "children": [
                     {"worker": "sa-0-cafe1101", "child": "20261121_100001_1e9a01",
                      "saved": "saved_history_audit", "label": "Saved history audit"},
                     {"worker": "sa-0-cafe1102", "child": "20261121_100002_1e9a02",
                      "saved": None, "label": "Субагент"}]}
        self.verify("agent-legacy", {"legacySavedAgents": saved})
        for field in ("named", "unnamed", "receipt"):
            bad = copy.deepcopy(saved)
            if field == "receipt":
                bad["receiptRowIds"] = [11, 11]
            else:
                bad["children"][int(field == "unnamed")]["label"] = "Copied from task"
            with self.assertRaises(workflow.WorkflowError):
                self.submit("agent-legacy", {"legacySavedAgents": bad})

    def test_approval_requires_accept_deny_and_distinct_panels(self):
        checks = dict.fromkeys(("multifile", "concurrentSameBasename", "denial", "approval", "nous", "forcedColors",
                                "narrow", "command", "secondaryPanel", "distinctPrimaryAndFocusedSession"), True)
        self.verify("chat-approval", {"result": checks})
        for field in checks:
            with self.assertRaises(workflow.WorkflowError):
                self.submit("chat-approval", {"result": {**checks, field: False}})

    def test_stop_requires_loaded_core_and_a_resume_of_the_same_checkpoint(self):
        stop = {"executionMode": "managed-worker", "neighborPreserved": True,
                "singleStop": True, "cardPreserved": True, "localQueuePreserved": True, "pausedCalls": 3,
                "coreImports": self.imports("gateway.hcv_tree_owner", "gateway.session_controls",
                                            "tui_gateway.contracts.canonical_sessions", "agent.managed_worker"),
                "stopped": {"checkpoint_id": "point", "state": "stopped", "remaining": []},
                "resumed": {"checkpoint_id": "point", "state": "resumed",
                            "children_resumed": [{"stored_id": "child", "subagent_id": "worker"}]}}
        self.verify("turn-control", stop)
        for bad in ({"coreImports": stop["coreImports"][:-1]}, {"singleStop": False},
                    {"resumed": {**stop["resumed"], "checkpoint_id": "other"}}):
            with self.assertRaises(workflow.WorkflowError):
                self.submit("turn-control", {**stop, **bad})

    def test_queue_requires_real_pending_and_terminal_ids_and_import_hash(self):
        pending = [{"kind": "async_delegation_complete", "admission_id": "a", "status": "queued"},
                   {"kind": "human", "admission_id": "b", "status": "queued"}]
        terminal = [{**entry, "status": "terminal"} for entry in pending]
        result = {"before": {"deliveries": pending}, "after": {"deliveries": terminal},
                  "coreImports": self.imports("gateway.hcv_tree_owner"),
                  "arrivals": [{"kind": part, "model": "mock-model"} for part in ("service", "user")],
                  "childModel": "kimi-for-coding", "reloadedPending": True, "reloadedHistory": True}
        self.verify("personal-queue", result)
        for bad in ({"coreImports": [{"module": "gateway.hcv_tree_owner", "sha256": "e" * 64}]},
                    {"after": {"deliveries": terminal[::-1]}}, {"reloadedPending": False}):
            with self.assertRaises(workflow.WorkflowError):
                self.submit("personal-queue", {**result, **bad})


if __name__ == "__main__":
    unittest.main(verbosity=2)
