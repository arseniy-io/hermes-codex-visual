"""Use synthetic release trees and the real queue/journal on private paths."""

import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from zipfile import ZipFile

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT / "scripts"))

import release_queue as queue
import release_queue_build as builder
import release_queue_install as engine
import release_workflow as workflow
from release_queue_live import (
    MANAGED_WORKER, TURN_CONTROL_MANIFEST, TURN_CONTROL_PATCH, TURN_CONTROL_STAGE,
    LiveError, stage_worker_update,
)
from release_queue_live_plan import ActiveCore, PlanError, describe_core, make_plan


PLUGIN = "hermes-codex-visual"
CORE_TARGET = "agent/turn_context.py"
CORE_HELPER = "agent/hcv_timeline.py"
CORE_BYTES = b"active turn context\n"
HELPER_BYTES = b"exact compatible helper\n"
AGENT_FILES = (
    "__init__.py", "assistant.py", "activity.py", "turn_changes.py", "timeline.py",
    "agent_receipts.py", "dashboard/manifest.json", "dashboard/plugin_api.py",
)


def put(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def write_json(path, value):
    put(path, json.dumps(value).encode("utf-8"))


def read(path):
    try:
        return path.read_bytes()
    except FileNotFoundError:
        return None


class Registry:
    result = None

    def complete_install(self, intent, selection, base, confirmation):
        self.result = intent, selection, base, confirmation

    def installed(self, intent):
        return self.result if self.result and self.result[0] == intent else None


class Maintenance:
    proven = True

    def __init__(self, receipt, changes, *, fail=False, core_pins=None):
        self.receipt = receipt
        self.core_pins = core_pins
        self.changes = {change["target"]: change for change in changes}
        self.fail = fail
        self.active = None
        self.probes = []

    def validate_targets(self, intent, targets):
        assert set(targets) == self.changes.keys()

    def enter(self, intent):
        assert self.active in (None, intent)
        self.active = intent

    def verify_base(self, intent, expected):
        assert self.active == intent
        assert expected == {name: value["before"] for name, value in self.changes.items()}

    def probe(self, intent, version, expected):
        assert self.active == intent
        for target, digest in expected.items():
            data = read(target)
            assert (None if data is None else workflow.digest(data)) == digest
        self.probes.append(version)
        if self.fail and version == "new":
            raise engine.InstallError("Isolated gateway unavailable")
        return {"intent_id": intent, "version": version, "evidence": {
            "release_version": self.receipt["version"],
            "archive_sha256": self.receipt["archive_sha256"],
            "desktop_loaded": True,
            "gateway_ready": True,
            "installed_components_verified": True,
            **({"core_files": self.core_pins} if self.core_pins is not None else {}),
        }}

    def leave(self, intent):
        assert self.active == intent
        self.active = None


class PlanTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="hcv-release-plan-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.project = self.root / "project"
        self.state = self.root / "state"
        self.desktop = self.root / "desktop" / PLUGIN
        self.agent = self.root / "agent" / PLUGIN
        self.core = self.root / "core"
        self.workspace = self.state / "build" / "workspace"
        self.old_workspace = self.root / "old-workspace"
        old = self.build(self.old_workspace, "1.0.0", "old")
        ready = self.build(self.workspace, "1.0.1", "new")
        self.old, self.old_archive, self.old_members, self.old_agents = old
        self.new, self.archive, self.members, self.agents = ready
        self.old["archive_sha256"] = workflow.digest(self.old_archive.read_bytes())
        shutil.copytree(self.old_workspace, self.project)
        self.old_archive = self.project / "dist" / self.old_archive.name
        put(self.desktop / "plugin.js", self.old_members["plugin.js"])
        for name in self.old_agents:
            put(self.agent / name, self.old_members[name])
        put(self.core / CORE_TARGET, CORE_BYTES)
        put(self.core / CORE_HELPER, HELPER_BYTES)
        old_bundle, _ = describe_core(self.old_members, self.old_agents)
        new_bundle, _ = describe_core(self.members, self.agents)
        self.evidence = ActiveCore(old_bundle, new_bundle, {
            CORE_TARGET: workflow.digest(CORE_BYTES), CORE_HELPER: workflow.digest(HELPER_BYTES),
        })
        self.save_candidate_receipt()

    def save_candidate_receipt(self):
        outputs = workflow.build_outputs(self.workspace, workflow.read_json(self.workspace / "package.json"),
                                         self.agents) + [".local/plugin.js"]
        self.receipt = {
            "version": self.new["version"], "snapshot": self.new, "workspace": str(self.workspace),
            "archive": str(self.archive), "archive_sha256": workflow.digest(self.archive.read_bytes()),
            "test_only": False,
            "outputs": {name: {"path": str(self.workspace / name),
                               "sha256": workflow.digest((self.workspace / name).read_bytes())}
                        for name in outputs},
        }

    def build(self, root, version, label, *, agent_version=None, extra_core_files=None, legacy=False):
        manifest = {"name": PLUGIN, "version": version, "hermesAgentPackage": True, "hermesTimelineCore": True}
        write_json(root / "package.json", manifest)
        write_json(root / "package-lock.json", {"version": version})
        put(root / "LICENSE", b"fixture license\n")
        put(root / "THIRD_PARTY_NOTICES.txt", b"fixture notices\n")
        put(root / f"source/{label}.js", label.encode())
        put(root / "source/untouched.js", b"common")
        put(root / "verification/sandbox.spec.mjs", b"fixture\n")
        for name in ("package.py", "build.mjs"):
            put(root / "scripts" / name, (PROJECT / "scripts" / name).read_bytes())
        if legacy:
            builder_path = root / "scripts/build.mjs"
            put(builder_path, builder_path.read_bytes().replace(
                b"['plugin.yaml', 'dashboard/manifest.json']", repr(["plugin.yaml", *AGENT_FILES]).encode()))
        put(root / "scripts/stage-hermes-timeline.py", b"# synthetic core stage\n")
        put(root / "scripts/install-hermes-timeline.py", b"# synthetic installer\n")
        folder = root / "source/hermes-timeline"
        put(folder / "timing.py", HELPER_BYTES)
        for name in ("file_capture.py", "core.patch", "README.md"):
            put(folder / name, b"fixture\n")
        write_json(folder / "manifest.json", {
            "version": 1, "files": {
                CORE_TARGET: {"candidate": workflow.digest(CORE_BYTES)},
                **(extra_core_files or {}),
            },
            "helpers": [{"source": "timing.py", "target": CORE_HELPER, "candidate": workflow.digest(HELPER_BYTES)}],
        })
        backend = root / "source/usage-backend"
        put(backend / "plugin.yaml", f"version: {agent_version or version}\n".encode())
        for name in AGENT_FILES:
            put(backend / name, (name + "\n").encode())
        put(backend / "activity.py", label.encode())
        put(root / "plugin.js", ("module " + label).encode())
        put(root / ".local/plugin.js", (root / "plugin.js").read_bytes())
        declared, agents = workflow.declared_files(root, manifest)
        for name in agents:
            if legacy or name not in workflow.AGENT_PYTHON:
                put(root / name, declared[name].read_bytes())
        archive = root / "dist" / f"{PLUGIN}-v{version}-local.zip"
        archive.parent.mkdir()
        with ZipFile(archive, "w") as package:
            for name, source in declared.items():
                package.writestr(PLUGIN + "/" + name, source.read_bytes())
        put(root / "dist/SHA256SUMS.txt",
            f"{workflow.digest(archive.read_bytes())}  {archive.name}\n"
            f"{workflow.digest((root / 'plugin.js').read_bytes())}  plugin.js\n".encode())
        base = builder.snapshot(root, self.state / "bases", builder.fingerprint(root)["id"])
        if agent_version is not None:
            return base, archive, {name: source.read_bytes() for name, source in declared.items()}, agents
        _, members, _, _ = workflow.read_archive(root, archive)
        return base, archive, members, agents

    def callback(self, **settings):
        settings.setdefault("active_core", self.evidence)
        return make_plan(self.project, self.state, self.desktop, self.agent, self.core, **settings)

    def plan(self, **settings):
        return self.callback(**settings)(self.old, self.new, self.members, self.receipt)

    def apply(self, callback, maintenance, store):
        intent = {"id": "f" * 64, "selection": {"base": self.old, "key": "selection"}}
        return queue.apply_ready(self.state, store, intent, self.receipt, maintenance, callback)

    def test_exact_archived_components_shared_outputs_and_core_guards(self):
        put(self.project / "source/untouched.js", b"independent edit")
        changes = self.plan()
        mapped = {row["target"]: row for row in changes}
        self.assertEqual(mapped[self.desktop / "plugin.js"]["after"], self.members["plugin.js"])
        for name in self.agents:
            if self.old_members.get(name) == self.members[name]:
                self.assertNotIn(self.agent / name, mapped)
            else:
                self.assertEqual(mapped[self.agent / name]["after"], self.members[name])
        self.assertEqual(mapped[self.project / "dist" / self.archive.name]["after"], self.archive.read_bytes())
        self.assertEqual(mapped[self.project / "source/old.js"]["after"], None)
        self.assertEqual(mapped[self.project / "source/new.js"]["before"], None)
        self.assertEqual(mapped[self.core / CORE_TARGET]["before"], workflow.digest(CORE_BYTES))
        self.assertEqual(mapped[self.core / CORE_TARGET]["after"], CORE_BYTES)
        self.assertNotIn(self.project / "source/untouched.js", mapped)
        self.assertNotIn(self.desktop / "LICENSE", mapped)
        self.assertNotIn(self.agent / "source/hermes-timeline/timing.py", mapped)
        self.assertEqual((self.desktop / "plugin.js").read_bytes(), self.old_members["plugin.js"])
        self.assertFalse((self.project / "dist" / self.archive.name).exists())

    def test_frozen_full_build_updates_sources_and_installed_agent_but_preserves_git_entries(self):
        old = self.build(self.root / "legacy", "1.0.0", "old", legacy=True)
        self.old, archive, _, _ = old
        self.old["archive_sha256"] = workflow.digest(archive.read_bytes())
        put(self.old_archive, archive.read_bytes())
        put(self.project / "dist/SHA256SUMS.txt", (archive.parent / "SHA256SUMS.txt").read_bytes())
        self.workspace = self.state / "legacy" / "workspace"
        self.new, self.archive, self.members, self.agents = self.build(self.workspace, "1.0.1", "new", legacy=True)
        self.save_candidate_receipt()
        for name in ("__init__.py", "dashboard/plugin_api.py"):
            put(self.project / name, b"Git entry")
        targets = {row["target"]: row["after"] for row in self.plan()}
        for name in workflow.AGENT_PYTHON:
            self.assertIn(name, self.receipt["outputs"])
            self.assertNotIn(self.project / name, targets)
        source = self.project / "source/usage-backend/activity.py"
        self.assertEqual(targets[source], b"new")
        self.assertEqual(targets[self.agent / "activity.py"], b"new")
        put(source, b"unrelated edit")
        with self.assertRaisesRegex(PlanError, "Unreviewed file.*activity.py"):
            self.plan()
        put(source, b"old")
        self.receipt["outputs"]["activity.py"]["sha256"] = "0" * 64
        with self.assertRaisesRegex(PlanError, "Ready build output differs from the ZIP"):
            self.plan()

    def test_project_cas_preserves_foreign_and_allows_exact_preapplied(self):
        affected = self.project / "source/new.js"
        put(affected, b"unrelated work")
        with self.assertRaisesRegex(PlanError, "Unreviewed file.*new.js"):
            self.plan()
        put(affected, b"reconciled project release")
        changes = self.plan(project_before={"source/new.js": workflow.digest(b"reconciled project release")})
        self.assertEqual(next(row["before"] for row in changes if row["target"] == affected),
                         workflow.digest(b"reconciled project release"))
        put(affected, b"new")
        changes = self.plan()
        self.assertNotIn(affected, {row["target"] for row in changes})
        put(self.project / "dist" / self.archive.name, b"foreign ZIP")
        with self.assertRaisesRegex(PlanError, "Unreviewed file.*local.zip"):
            self.plan()

    def test_known_mixed_installed_base_and_hardlink_refusal(self):
        put(self.desktop / "plugin.js", b"separately verified Desktop")
        with self.assertRaisesRegex(PlanError, "Unreviewed file.*plugin.js"):
            self.plan()
        pins = {"plugin.js": workflow.digest(b"separately verified Desktop")}
        changes = {row["target"]: row for row in self.plan(installed_before=pins)}
        self.assertEqual(changes[self.desktop / "plugin.js"]["before"], pins["plugin.js"])
        os.link(self.agent / "assistant.py", self.root / "unchanged-hardlink")
        self.assertNotIn(self.agent / "assistant.py", {row["target"] for row in self.plan(installed_before=pins)})
        os.link(self.agent / "plugin.yaml", self.root / "changed-hardlink")
        with self.assertRaisesRegex(PlanError, "independent regular file.*plugin.yaml"):
            self.plan(installed_before=pins)

    def test_legacy_base_loads_archived_zip_and_checks_split_version(self):
        previous, archive, members, _ = self.build(self.root / "legacy", "1.0.0", "old",
                                                    agent_version="0.9.9")
        archived = self.state / "archives" / archive.name
        put(archived, archive.read_bytes())
        self.old = dict(previous, archive=str(archived), archive_sha256=workflow.digest(archive.read_bytes()),
                        agent_version="0.9.9")
        for target in (self.agent / "plugin.yaml", self.project / "plugin.yaml",
                       self.project / "source/usage-backend/plugin.yaml"):
            put(target, members["plugin.yaml"])
        put(self.project / "dist/SHA256SUMS.txt", (archive.parent / "SHA256SUMS.txt").read_bytes())
        changes = {row["target"]: row for row in self.plan()}
        self.assertEqual(changes[self.agent / "plugin.yaml"]["before"], workflow.digest(members["plugin.yaml"]))
        self.assertEqual(changes[self.agent / "plugin.yaml"]["after"], b"version: 1.0.1\n")
        del self.old["agent_version"]
        with self.assertRaisesRegex(PlanError, "Previous ZIP agent version differs"):
            self.plan()
        self.old["archive"] = str(archive)
        with self.assertRaisesRegex(PlanError, "inside state/archives"):
            self.plan()

    def test_core_evidence_blocks_missing_drift_and_unapproved_checkout(self):
        with self.assertRaisesRegex(PlanError, "need reviewed active-core evidence"):
            self.plan(active_core=None)
        stale = ActiveCore(self.evidence.old_bundle_sha256, "0" * 64, self.evidence.files)
        with self.assertRaisesRegex(PlanError, "Core bundle differs"):
            self.plan(active_core=stale)
        incomplete = ActiveCore(self.evidence.old_bundle_sha256, self.evidence.new_bundle_sha256, {
            CORE_TARGET: workflow.digest(CORE_BYTES),
        })
        with self.assertRaisesRegex(PlanError, "coverage differs"):
            self.plan(active_core=incomplete)
        put(self.core / CORE_HELPER, b"unexpected")
        with self.assertRaisesRegex(PlanError, "Active core changed"):
            self.plan()
        bogus = ActiveCore(self.evidence.old_bundle_sha256, self.evidence.new_bundle_sha256, {
            **self.evidence.files, CORE_HELPER: workflow.digest(b"unexpected"),
        })
        with self.assertRaisesRegex(PlanError, "not a candidate or approved successor"):
            self.plan(active_core=bogus)

    def test_dialog_upgrade_pins_native_additions_helpers_and_existing_modules(self):
        import difflib
        import release_queue_live as live
        from unittest.mock import patch

        engine = (PROJECT / live.COMMENTARY_STAGER).read_bytes()
        put(self.project / live.COMMENTARY_STAGER, engine)
        old = {live.COMMENTARY_STAGER: engine}
        new = dict(old)
        pins, expected, originals = {}, {}, {}
        for prefix, targets in live.DIALOG_FAMILIES.items():
            earlier, current, full = {}, {}, []
            for name in sorted(targets):
                first, second = "answer = 1\n", "answer = 2\n"
                raw = first.encode()
                put(self.core / name, raw)
                originals[name] = workflow.digest(raw)
                expected[name] = second.encode()
                delta = "".join(difflib.unified_diff([first], [second], "a/" + name, "b/" + name))
                full.append(delta)
                current[name] = {"baseline": originals[name], "candidate": workflow.digest(expected[name])}
                if name not in live.DIALOG_ADDITIONS:
                    pins[name] = originals[name]
                    earlier[name] = {"baseline": originals[name], "candidate": originals[name]}
                    current[name]["upgrade"] = {"from": originals[name], "patch": delta}
            old[prefix + "/manifest.json"] = json.dumps({"files": earlier}).encode()
            new[prefix + "/manifest.json"] = json.dumps({"files": current}).encode()
            new[prefix + "/core.patch"] = "".join(full).encode()
        for name, source in live.DIALOG_HELPERS.items():
            old[source], new[source] = b"original = 1\n", b"revised = 2\n"
            put(self.core / name, old[source])
            originals[name] = pins[name] = workflow.digest(old[source])
            expected[name] = new[source]
        pair = tuple(workflow.inputs_hash({k: workflow.digest(v) for k, v in parts.items()})
                     for parts in (old, new))
        with patch.object(live, "DIALOG_BUNDLES", pair):
            self.assertEqual(live.stage_core_updates(self.project, self.core, old, new, pins), (originals, expected))
            self.assertLessEqual(expected.keys(), live.LIVE_CORE_REPLACEMENTS)
            self.assertFalse(pins.keys() & live.DIALOG_ADDITIONS)
            for name in expected:
                target = self.core / name
                before = target.read_bytes()
                target.write_bytes(b"unexpected = 1\n")
                with self.subTest(name=name), self.assertRaises(live.LiveError):
                    live.stage_core_updates(self.project, self.core, old, new, pins)
                target.write_bytes(before)
            with self.assertRaises(live.LiveError):
                live.stage_core_updates(self.project, self.core, old, new, {})
            with self.assertRaises(live.LiveError):
                live.stage_core_updates(self.project, self.core, old, {**new, "unrelated": b"x"}, pins)

    def test_picker_upgrades_are_limited_to_the_reviewed_pair_and_preimages(self):
        from unittest.mock import patch
        import difflib
        import release_queue_live as live

        prefix = "source/hermes-model-speed/"
        manifest = prefix + "manifest.json"
        source = prefix + "hcv_model_speed.py"
        engine = (PROJECT / live.COMMENTARY_STAGER).read_bytes()
        put(self.project / live.COMMENTARY_STAGER, engine)
        old = {live.COMMENTARY_STAGER: engine, source: b"value = 1\n", prefix + "core.patch": b"old"}
        new = {**old, source: b"value = 2\n", prefix + "core.patch": b"new"}
        original, revised = {}, {}
        pins, expected = {}, {}
        for name in live.PICKER_UPGRADES:
            first, second = "answer = 1\n", "answer = 2\n"
            put(self.core / name, first.encode())
            pins[name] = workflow.digest(first.encode())
            expected[name] = second.encode()
            original[name] = {"baseline": "unchanged", "candidate": pins[name]}
            change = "".join(difflib.unified_diff([first], [second], "a/" + name, "b/" + name))
            revised[name] = {"baseline": "unchanged", "candidate": workflow.digest(expected[name]),
                             "upgrade": {"from": pins[name], "patch": change}}
        name = live.PICKER_HELPER
        put(self.core / name, old[source])
        pins[name] = workflow.digest(old[source])
        expected[name] = new[source]
        for parts, files, baseline in ((old, original, "previous"), (new, revised, pins[name])):
            helper = {"target": name, "source": "hcv_model_speed.py", "baseline": baseline,
                      "candidate": workflow.digest(parts[source])}
            parts[manifest] = json.dumps({"files": files, "helper": helper}).encode()
        pair = tuple(workflow.inputs_hash({k: workflow.digest(v) for k, v in part.items()})
                     for part in (old, new))

        def stage(parts=new, installed=pins):
            return live.stage_core_updates(self.project, self.core, old, parts, installed)

        with patch.object(live, "PICKER_BUNDLES", pair):
            self.assertEqual(stage(), (pins, expected))
            self.assertLessEqual(expected.keys(), live.LIVE_CORE_REPLACEMENTS)
            for target in expected:
                self.assertEqual(workflow.digest(read(self.core / target)), pins[target])
                with self.assertRaisesRegex(LiveError, "installed pin"):
                    stage(installed={**pins, target: "changed"})
            with self.assertRaises(LiveError):
                stage({**new, source: b"unreviewed"})
            put(self.core / name, b"unexpected")
            with self.assertRaisesRegex(LiveError, "installed pin"):
                stage()

    def test_helper_update_needs_both_complete_bundles_and_exact_installed_bytes(self):
        from unittest.mock import patch
        import release_queue_live as live

        old = {source: b"value = 1" for source in live.REVIEWED_HELPERS.values()}
        new = {source: b"value = 2" for source in old}
        pins = {}
        for target, source in live.REVIEWED_HELPERS.items():
            put(self.core / target, old[source])
            pins[target] = workflow.digest(old[source])
        pair = tuple(workflow.inputs_hash({k: workflow.digest(v) for k, v in part.items()})
                     for part in (old, new))

        def stage(parts=new, installed=pins):
            return live.stage_core_updates(self.project, self.core, old, parts, installed)

        with self.assertRaises(LiveError):
            stage()
        with patch.object(live, "HELPER_BUNDLES", pair):
            self.assertEqual(stage(), (pins, {name: new[src] for name, src in live.REVIEWED_HELPERS.items()}))
            for name, src in live.REVIEWED_HELPERS.items():
                self.assertEqual(read(self.core / name), old[src])
            with self.assertRaises(LiveError):
                stage({**new, "other": b"unexpected"})
            with self.assertRaisesRegex(LiveError, "installed base"):
                stage(installed={})
            put(self.core / name, b"unexpected")
            with self.assertRaisesRegex(LiveError, "installed base"):
                stage()

    def test_stop_recovery_plan_only_stages_the_one_pinned_helper(self):
        from unittest.mock import patch
        import release_queue_live as live

        target = "tui_gateway/hcv_stop_tree.py"
        source = live.REVIEWED_HELPERS[target]
        old = {source: b"value = 1", "scripts/install-hermes-turn-control.py": b"old"}
        new = {source: b"value = 2", "scripts/install-hermes-turn-control.py": b"new"}
        put(self.core / target, old[source])
        pins = {target: workflow.digest(old[source])}
        pair = tuple(workflow.inputs_hash({k: workflow.digest(v) for k, v in part.items()})
                     for part in (old, new))
        with patch.object(live, "STOP_HELPER_BUNDLES", pair):
            staged = live.stage_core_updates(self.project, self.core, old, new, pins)
            self.assertEqual(staged, (pins, {target: new[source]}))
            self.assertEqual(read(self.core / target), old[source])
            with self.assertRaisesRegex(LiveError, "installed base"):
                live.stage_core_updates(self.project, self.core, old, new, {})
            with self.assertRaises(LiveError):
                live.stage_core_updates(self.project, self.core, old, {**new, "extra": b"x"}, pins)

    def test_stages_a_pinned_worker_without_writing_the_live_file(self):
        original, updated = b"value = 1\n", b"value = 2\n"
        baseline = workflow.digest(b"value = 0\n")
        pin = workflow.digest(original)
        put(self.core / MANAGED_WORKER, original)
        stager = (PROJECT / TURN_CONTROL_STAGE).read_bytes()
        put(self.project / TURN_CONTROL_STAGE, stager)
        old = {TURN_CONTROL_STAGE: stager, TURN_CONTROL_PATCH: b"", TURN_CONTROL_MANIFEST: json.dumps({
            "version": 1, "files": {MANAGED_WORKER: {"baseline": baseline, "candidate": pin}},
        }).encode()}
        entry = {"baseline": baseline, "previous_candidate": pin, "candidate": workflow.digest(updated)}
        new = {**old, TURN_CONTROL_PATCH: (f"--- a/{MANAGED_WORKER}\n+++ b/{MANAGED_WORKER}\n"
                                           "@@ -1 +1 @@\n-value = 1\n+value = 2\n").encode(),
               TURN_CONTROL_MANIFEST: json.dumps({"version": 1, "files": {MANAGED_WORKER: entry}}).encode()}
        self.assertEqual(stage_worker_update(self.project, self.core, old, new, {MANAGED_WORKER: pin}),
                         {MANAGED_WORKER: updated})
        self.assertEqual((self.core / MANAGED_WORKER).read_bytes(), original)
        entry["baseline"] = "0" * 64
        new[TURN_CONTROL_MANIFEST] = json.dumps({"version": 1, "files": {MANAGED_WORKER: entry}}).encode()
        with self.assertRaisesRegex(LiveError, "does not match the installed worker pin"):
            stage_worker_update(self.project, self.core, old, new, {MANAGED_WORKER: pin})

    def test_rejects_tampered_archive_output_and_frozen_source(self):
        desktop = self.workspace / "plugin.js"
        put(desktop, b"unverified output")
        with self.assertRaisesRegex(PlanError, "Ready build output differs.*plugin.js"):
            self.plan()
        put(desktop, self.members["plugin.js"])
        put(self.workspace / "source/new.js", b"changed input")
        with self.assertRaisesRegex(PlanError, "workspace differs"):
            self.plan()
        put(self.workspace / "source/new.js", b"new")
        put(self.archive, b"changed ZIP")
        with self.assertRaisesRegex(PlanError, "ZIP SHA-256 changed"):
            self.plan()

    def test_apply_ready_uses_exact_plan_and_restores_all_touched_paths(self):
        changes = self.plan()
        callback = self.callback()
        old = {row["target"]: read(row["target"]) for row in changes}
        store = Registry()
        failed = Maintenance(self.receipt, changes, fail=True)
        with self.assertRaisesRegex(engine.InstallError, "Previous release restored"):
            self.apply(callback, failed, store)
        self.assertEqual(failed.probes, ["new", "old"])
        self.assertIsNone(store.result)
        self.assertEqual({target: read(target) for target in old}, old)
        maintenance = Maintenance(self.receipt, changes)
        result = self.apply(callback, maintenance, store)
        self.assertEqual(result["status"], "committed")
        self.assertEqual(maintenance.probes, ["new"])
        self.assertEqual(store.result[2]["archive_sha256"], self.receipt["archive_sha256"])
        self.assertEqual({row["target"]: read(row["target"]) for row in changes},
                         {row["target"]: row["after"] for row in changes})

    def test_new_core_target_needs_exact_stage_and_is_registered_on_activation(self):
        name = "agent/conversation_loop.py"
        old, new = b"quiet = False\n", b"quiet = True\n"
        target = self.core / name
        put(target, old)
        self.workspace = self.state / "extended-build" / "workspace"
        self.new, self.archive, self.members, self.agents = self.build(
            self.workspace, "1.0.1", "new",
            extra_core_files={name: {"baseline": workflow.digest(old), "candidate": workflow.digest(new)}},
        )
        self.save_candidate_receipt()
        self.old["core_files"] = dict(self.evidence.files)
        new_digest, _ = describe_core(self.members, self.agents)
        old_pins = {**self.evidence.files, name: workflow.digest(old)}
        valid = ActiveCore(self.evidence.old_bundle_sha256, new_digest, old_pins, {name: new})
        with self.assertRaisesRegex(PlanError, "New core targets need exact"):
            self.plan(active_core=ActiveCore(valid.old_bundle_sha256, new_digest, old_pins))
        with self.assertRaisesRegex(PlanError, "not a candidate or approved successor"):
            self.plan(active_core=ActiveCore(valid.old_bundle_sha256, new_digest, old_pins, {name: b"drift"}))

        changes = self.plan(active_core=valid)
        callback = self.callback(active_core=valid)
        store = Registry()
        failed = Maintenance(self.receipt, changes, core_pins=self.old["core_files"])
        with self.assertRaisesRegex(engine.InstallError, "activation proof has invalid runtime pins"):
            self.apply(callback, failed, store)
        self.assertEqual(failed.probes, ["new", "old"])
        self.assertEqual(read(target), old)
        self.assertIsNone(store.result)

        new_pins = {**old_pins, name: workflow.digest(new)}
        maintenance = Maintenance(self.receipt, changes, core_pins=new_pins)
        self.assertEqual(self.apply(callback, maintenance, store)["status"], "committed")
        self.assertEqual(read(target), new)
        self.assertEqual(store.result[2]["core_files"], new_pins)

    def test_engine_rejects_foreign_write_after_planning(self):
        changes = self.plan()
        maintenance = Maintenance(self.receipt, changes)
        store = Registry()
        affected = self.project / "source/old.js"

        def stale_plan(old, new, members, receipt):
            put(affected, b"another writer")
            return changes

        with self.assertRaisesRegex(engine.InstallError, "Unexpected bytes, absence or permissions"):
            self.apply(stale_plan, maintenance, store)
        self.assertEqual(affected.read_bytes(), b"another writer")
        self.assertEqual((self.desktop / "plugin.js").read_bytes(), self.old_members["plugin.js"])
        self.assertIsNone(store.result)


if __name__ == "__main__":
    unittest.main()

