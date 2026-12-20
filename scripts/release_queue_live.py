"""Windows Hermes maintenance for a frozen, already verified queue release."""

from contextlib import contextmanager
from datetime import datetime, timezone
import json
import os
from pathlib import Path
from runpy import run_path
from secrets import token_hex
import subprocess
import time
from uuid import uuid4

import release_lock as shared
import release_queue_build as builder
import release_queue_install as installer
import release_queue_live_b2 as desktop_b2
import release_queue_live_fence as fence
import release_queue_live_plan as plans
import release_workflow as workflow
from release_queue_store import QueueError


DESKTOP = "hermes-agent/apps/desktop/release/win-unpacked/Hermes.exe"
PLUGIN_ID = "hermes-codex-visual"
ROOT = "hermes"
MANAGED_WORKER = "agent/managed_worker.py"
TURN_CONTROL_STAGE = "scripts/stage-hermes-turn-control.py"
TURN_CONTROL_MANIFEST = "source/hermes-turn-control/manifest.json"
TURN_CONTROL_PATCH = "source/hermes-turn-control/queue-controls.patch"

COMMENTARY_STAGER = "scripts/stage-hermes-tool-display.py"
COMMENTARY_STAGER_OLD = "20301d58008c6e5c121518a143209ebf42fb0b9a55ec64c0a942d023c2a0f37f"
COMMENTARY_FAMILIES = {
    "source/hermes-model-speed": frozenset({
        "agent/conversation_loop.py", "agent/turn_tool_round.py", "agent/codex_runtime.py",
        "agent/transports/codex_app_server_session.py", "agent/codex_responses_adapter.py",
        "agent/transports/codex.py", "agent/turn_truncation.py",
    }),
    "source/hermes-timeline": frozenset({"agent/stream_delivery.py"}),
}
COMMENTARY_MATERIAL = {COMMENTARY_STAGER} | {
    prefix + suffix for prefix in COMMENTARY_FAMILIES for suffix in ("/manifest.json", "/core.patch")
}
COMMENTARY_MATERIAL_SHA256 = "b097fb360d6dbf06f948af0a0fe6a92b38acdc3f67fb65276ea35acfc00eaf6a"
# Exact pair of complete core bundles. Only the four standalone helpers
# need new runtime bytes, the other changes are their manifests and docs.
HELPER_BUNDLES = (
    "65e0dbc7718f1fb3b507b124d0be4a8d63f9ed3568c2c114f91d97cff80fe701",
    "0d7ae88af2cd5d9883dc1986112ac9a00c4adf5ae558ac5bf0f0ee84c83ddab7",
)
# The 145 recovery fix changes one runtime helper. Four standalone
# installers and the helper manifest also contribute to the ZIP identity.
STOP_HELPER_BUNDLES = (
    "0d7ae88af2cd5d9883dc1986112ac9a00c4adf5ae558ac5bf0f0ee84c83ddab7",
    "fa329013f80e00f0e9c0584bb6047e4309f252c3c45aaac05be0ef73a3186495",
)
REVIEWED_HELPERS = {
    "gateway/hcv_tree_owner.py": "source/hermes-turn-control/hcv_tree_owner.py",
    "tools/hcv_inproc_tree.py": "source/hermes-turn-control/hcv_inproc_tree.py",
    "tui_gateway/hcv_stop_tree.py": "source/hermes-turn-control/hcv_stop_tree.py",
    "tools/hcv_file_changes.py": "source/hermes-timeline/file_capture.py",
}
# The two picker upgrades and their helper were reviewed together. Match the
# entire old and new runtime bundles before interpreting any upgrade hunks.
PICKER_BUNDLES = (
    STOP_HELPER_BUNDLES[1],
    "63bb5fba3c8197c67638cbfd58b923322d1b8a52d1b6b73a021eebd17cebaabb",
)
PICKER_UPGRADES = frozenset({"agent/codex_service_tiers.py", "gateway/session_config.py"})
PICKER_HELPER = "agent/hcv_model_speed.py"
# Mixed transition from 147. Two previously untouched native display modules
# require verified preimages in addition to the installed release's pins.
DIALOG_BUNDLES = (
    PICKER_BUNDLES[1],
    "d354f2a20c5f2c543bf7eccfb367e7735ef0b3f3dd8bbc5d1d37e80958a54aa7",
)
DIALOG_ADDITIONS = frozenset({"agent/history_commentary.py", "agent/turn_response_intake.py"})
DIALOG_FAMILIES = {
    "source/hermes-model-speed": COMMENTARY_FAMILIES["source/hermes-model-speed"],
    "source/hermes-timeline": DIALOG_ADDITIONS | {
        "agent/stream_delivery.py", "agent/chat_completion_helpers.py", "agent/turn_finalizer.py",
    },
}
DIALOG_HELPERS = {
    "tools/delegate_tree_resume.py": "source/hermes-turn-control/delegate_tree_resume.py",
    "gateway/hcv_tree_owner.py": REVIEWED_HELPERS["gateway/hcv_tree_owner.py"],
    "tui_gateway/hcv_stop_tree.py": REVIEWED_HELPERS["tui_gateway/hcv_stop_tree.py"],
}
LIVE_CORE_REPLACEMENTS = {MANAGED_WORKER, PICKER_HELPER}.union(
    *COMMENTARY_FAMILIES.values(), REVIEWED_HELPERS, PICKER_UPGRADES, *DIALOG_FAMILIES.values(), DIALOG_HELPERS)


class LiveError(QueueError):
    pass


def local_root():
    if os.name != "nt" or not os.environ.get("LOCALAPPDATA"):
        raise LiveError("Working Hermes maintenance is available on its registered Windows installation")
    return workflow.plain(Path(os.environ["LOCALAPPDATA"]) / ROOT)


def quiet_options():
    startup = subprocess.STARTUPINFO()
    startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    startup.wShowWindow = subprocess.SW_HIDE
    return {"startupinfo": startup, "creationflags": subprocess.CREATE_NO_WINDOW}


class HostControl:
    def __init__(self, project, root, state):
        self.project = project
        self.root = root
        self.state = state
        runtime_id = workflow.pinned_test_runtime(project)["runtime_id"]
        location = Path(os.environ["LOCALAPPDATA"]) / "hermes-codex-visual-test/runtimes"
        self.python = workflow.plain(location / runtime_id / "venv/Scripts/python.exe")
        if not self.python.is_file():
            raise LiveError("The verified Hermes control interpreter is missing")

    def command(self, operation):
        return [str(self.python), "-I", "-B", "-X", "utf8",
                str(Path(__file__).with_name("release_queue_live_host.py")),
                "--hermes-root", str(self.root), operation]

    def read(self, operation, timeout=25):
        try:
            result = subprocess.run(self.command(operation), cwd=self.project, timeout=timeout,
                                    capture_output=True, text=True, encoding="utf-8", **quiet_options())
        except subprocess.TimeoutExpired as error:
            raise LiveError(f"Hermes did not complete the {operation} check") from error
        if result.returncode:
            try:
                problem = json.loads(result.stderr).get("error")
            except ValueError:
                problem = None
            raise LiveError(problem or f"Hermes control check failed: {operation}")
        return json.loads(result.stdout)

    @contextmanager
    def native_update(self):
        path = workflow.plain(self.state / "maintenance-log" / (uuid4().hex + ".json"))
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as output:
            handle = subprocess.Popen(self.command("lock"), cwd=self.project, stdin=subprocess.PIPE,
                                      stdout=output, stderr=subprocess.DEVNULL, **quiet_options())
            try:
                deadline = time.monotonic() + 12
                while True:
                    if handle.poll() is not None:
                        raise LiveError("The normal Hermes updater is busy or its lock could not be acquired")
                    if path.stat().st_size:
                        if workflow.read_json(path) != {"locked": True}:
                            raise LiveError("The native Hermes update lock returned an unknown receipt")
                        break
                    if time.monotonic() >= deadline:
                        raise LiveError("The native Hermes update lock did not answer")
                    time.sleep(0.1)
                yield handle
                if handle.poll() is not None:
                    raise LiveError("The native Hermes update owner exited during maintenance")
            finally:
                handle.stdin.close()
                try:
                    handle.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    handle.terminate()
                    handle.wait(timeout=5)


@contextmanager
def project_owner(project, state):
    from release_queue import process_guard

    with process_guard(state / "live-activation.guard") as acquired:
        if not acquired:
            raise LiveError("Another accumulated release process is running")
        owner = "accumulated-release-live-" + state.name
        try:
            shared.change(project, "acquire", owner, task="Apply verified accumulated release")
        except shared.OwnershipError as error:
            raise LiveError(str(error)) from error
        try:
            shared.change(project, "phase", owner, phase="install")
            yield
        finally:
            shared.change(project, "release", owner, note="Accumulated release phase finished; see its journal")


def target_metadata(path):
    return installer._read_target(path)


def configure(project, state, passes):
    """Install reviewed passive admission checks. Each replacement is atomic."""
    if not all(passes.get(key) is True for key in ("packaged_start_gate", "python_start_gate", "owner_death")):
        raise LiveError("The Windows startup checks have not been confirmed")
    root = local_root()
    assert_setup_not_staged(root)
    if workflow.plain(root / fence.MARKER_NAME).exists():
        raise LiveError("Recover the outstanding maintenance journal before changing launch hooks")
    host = HostControl(project, root, state)
    workflow.check_test_runtime(project)
    proposed = fence.patch_gate_files(root)
    changes = [item for item in proposed if item["before"] != item["after"]]
    saved = workflow.plain(state / "launch-hooks" / uuid4().hex)
    saved.mkdir(parents=True)
    for index, item in enumerate(changes):
        path = item["target"]
        workflow.put_new(saved / f"{index}-before{path.suffix}", item["before"])
        workflow.put_new(saved / f"{index}-after{path.suffix}", item["after"])
        if path.suffix == ".py":
            compile(item["after"], str(path), "exec")
        else:
            subprocess.run([workflow.tool("node"), "--check", str(saved / f"{index}-after{path.suffix}")],
                           check=True, capture_output=True, **quiet_options())
    workflow.write_json(saved / "targets.json", {"files": [
        {"path": str(item["target"]), "before_sha256": workflow.digest(item["before"]),
         "after_sha256": workflow.digest(item["after"])} for item in changes]})
    with project_owner(project, state), host.native_update():
        assert_setup_not_staged(root)
        assert_desktop_closed(host)
        for item in changes:
            path = item["target"]
            current, metadata = target_metadata(path)
            if current != item["before"]:
                raise LiveError(f"Hermes launch file changed during setup: {path.name}")
            with installer._stage(path, item["after"], metadata) as (pending, _):
                if target_metadata(path) != (current, metadata):
                    raise LiveError(f"Hermes launch file changed before replacement: {path.name}")
                installer._move(pending, path, replace=True)
    fence.verify_gate_files(root)
    config = {"schema": 1, "root": str(root), "hook_proof": passes, "backup": str(saved),
              "registeredAt": datetime.now(timezone.utc).isoformat()}
    workflow.write_json(state / "live.json", config)
    return config


def installed_package_roots(root):
    return root / "desktop-plugins" / PLUGIN_ID, root / "plugins" / PLUGIN_ID


def assert_setup_not_staged(root):
    profiles = workflow.plain(root / "profiles")
    homes = [root, *(item for item in profiles.iterdir() if item.is_dir())] if profiles.is_dir() else [root]
    for home in homes:
        if workflow.plain(home / "hermes-setup.exe").exists():
            raise LiveError("Finish the staged native Hermes update before installing the plugin")


def assert_desktop_closed(host):
    if any(process["role"] == "desktop" for process in host.read("processes")):
        raise LiveError("Close the working Hermes window through its normal Exit action to continue")


class Maintenance:
    """Engine callbacks. Restore through the same persisted startup barrier."""

    def __init__(self, project, state, config, store, probe):
        self.project = project
        self.state = state
        self.root = local_root()
        if config["schema"] != 1 or workflow.plain(Path(config["root"])) != self.root:
            raise LiveError("The working Hermes installation differs from its registration")
        fence.verify_gate_files(self.root)
        self.host = HostControl(project, self.root, state)
        self.store = store
        self.probe_package = probe
        self.marker = workflow.plain(self.root / fence.MARKER_NAME)
        self.permit = workflow.plain(self.root / fence.PROBE_NAME)
        self.companion = None
        self.proven = True

    def validate_targets(self, intent_id, targets):
        desktop, agent = installed_package_roots(self.root)
        core = {self.root / "hermes-agent" / name for name in LIVE_CORE_REPLACEMENTS}
        if self.companion:
            if not self.companion.targets.keys() <= set(targets):
                raise LiveError("Incomplete Desktop update in installation journal")
            core.update(self.companion.targets)
        for target in targets:
            if not (target == desktop / "plugin.js" or target in core or target.is_relative_to(agent)
                    or target.is_relative_to(self.project)):
                raise LiveError(f"Release tried to replace a file outside its registered scope: {target.name}")

    def _marker_content(self, intent_id):
        return {"schema": 1, "intent_id": intent_id, "project": str(self.project)}

    def marker_owner(self, intent_id):
        if not self.marker.exists():
            return False
        if workflow.read_json(self.marker) != self._marker_content(intent_id):
            raise LiveError("Another maintenance request owns the persistent Hermes startup barrier")
        return True

    def revoke_probe(self, intent_id):
        if self.permit.exists():
            permit = workflow.read_json(self.permit)
            if permit.get("schema") != 1 or permit.get("intent_id") != intent_id:
                raise LiveError("An unknown probe owns the isolated startup permission")
            self.permit.unlink()

    def enter(self, intent_id):
        fence.verify_gate_files(self.root)
        assert_setup_not_staged(self.root)
        assert_desktop_closed(self.host)
        if not self.marker_owner(intent_id):
            if self.permit.exists():
                raise LiveError("An isolated startup permission exists outside its maintenance window")
            text = json.dumps(self._marker_content(intent_id), ensure_ascii=True).encode("ascii")
            workflow.put_new(self.marker, text + b"\n")
        self.revoke_probe(intent_id)
        # Two-sided admission: any launch accepted before the durable marker
        # owns a lease published before it read the marker.
        assert_desktop_closed(self.host)
        self.host.read("pause", timeout=45)
        deadline = time.monotonic() + 8
        while self.host.read("processes"):
            if time.monotonic() >= deadline:
                raise LiveError("Hermes still has a local process inside the installation")
            time.sleep(0.25)
        self.marker_owner(intent_id)

    def verify_base(self, intent_id, expected):
        if not self.marker_owner(intent_id):
            raise LiveError("The durable Hermes startup barrier was lost")
        self._verify_core(self.store.current_base())
        if self.companion:
            self.companion.verify(expected, "old")

    def _verify_core(self, base):
        pins = base.get("core_files", {})
        if not pins:
            raise LiveError("The release has no verified working runtime inventory")
        for name, checksum in pins.items():
            target = workflow.plain(self.root / "hermes-agent" / workflow.safe_name(name))
            if workflow.digest(workflow.regular(target)) != checksum:
                raise LiveError(f"Working Hermes runtime differs from the verified release: {name}")

    def probe(self, intent_id, version, expected):
        fence.verify_gate_files(self.root)
        if not self.marker_owner(intent_id):
            raise LiveError("Hermes startup barrier disappeared before activation")
        intent = self.store.pending_install()
        base = self.store.current_base()
        pins = dict(base["core_files"])
        if version == "new":
            for name in LIVE_CORE_REPLACEMENTS:
                target = self.root / "hermes-agent" / name
                if target in expected:
                    pins[name] = expected[target]
        self._verify_core({"core_files": pins})
        if self.companion:
            self.companion.verify(expected, version)
        if version == "new":
            record = self.store.candidate(intent["selection"]["key"]) if intent else None
            if not record or record["state"] != "ready":
                raise LiveError("The frozen candidate disappeared during activation")
            release = record["details"]
            desktop_version = release["version"]
            agent_version = desktop_version
            checksum = release["archive_sha256"]
            archive = Path(release["archive"])
        else:
            desktop_version = base["version"]
            agent_version = base["agent_version"]
            checksum = base["archive_sha256"]
            archive = Path(base["archive"])
        if workflow.digest(workflow.regular(archive)) != checksum:
            raise LiveError("The prepared activation archive changed")
        sandbox = workflow.plain(self.state / "runtime-probes" / uuid4().hex)
        sandbox.mkdir(parents=True)
        token = token_hex(32)
        permit = {"schema": 1, "intent_id": intent_id, "token_sha256": workflow.digest(token.encode("ascii")),
                  "probe_root": str(sandbox)}
        workflow.put_new(self.permit, json.dumps(permit, ensure_ascii=True).encode("ascii") + b"\n")
        try:
            evidence = self.probe_package(self.project, archive, desktop_version, agent_version,
                                          token=token, sandbox=sandbox)
        finally:
            self.revoke_probe(intent_id)
        if not isinstance(evidence, dict) or any(evidence.get(key) is not True for key in (
                "desktop_loaded", "gateway_ready", "installed_components_verified")):
            raise LiveError("The guarded isolated activation did not confirm both components")
        if MANAGED_WORKER in pins and evidence.get("managed_worker_sha256") != pins[MANAGED_WORKER]:
            raise LiveError("The isolated process did not import the verified managed worker")
        return {"intent_id": intent_id, "version": version, "evidence": {
            **evidence, "release_version": desktop_version, "archive_sha256": checksum, "core_files": pins}}

    def leave(self, intent_id):
        fence.verify_gate_files(self.root)
        assert_setup_not_staged(self.root)
        if self.marker_owner(intent_id):
            self.revoke_probe(intent_id)
            self.marker.unlink()


def stage_worker_update(project, core, old_parts, new_parts, pins):
    required = {TURN_CONTROL_STAGE, TURN_CONTROL_MANIFEST, TURN_CONTROL_PATCH}
    if not required <= old_parts.keys() & new_parts.keys():
        raise LiveError("The turn-control update is missing reviewed package files")
    changed = {name for name in old_parts.keys() | new_parts.keys() if old_parts.get(name) != new_parts.get(name)}
    if changed != {TURN_CONTROL_MANIFEST, TURN_CONTROL_PATCH}:
        raise LiveError("This core change needs a separately reviewed transition")
    before_manifest = json.loads(old_parts[TURN_CONTROL_MANIFEST])
    after_manifest = json.loads(new_parts[TURN_CONTROL_MANIFEST])
    previous_worker = before_manifest["files"].pop(MANAGED_WORKER, None)
    worker = after_manifest["files"].pop(MANAGED_WORKER, None)
    if (before_manifest != after_manifest or not isinstance(previous_worker, dict) or not isinstance(worker, dict)
            or worker.get("baseline") != previous_worker.get("baseline")
            or worker.get("previous_candidate") != pins.get(MANAGED_WORKER)):
        raise LiveError("The turn-control update does not match the installed worker pin")
    stage = workflow.plain(project / TURN_CONTROL_STAGE)
    if workflow.regular(stage) != new_parts[TURN_CONTROL_STAGE]:
        raise LiveError("The reviewed turn-control staging script changed")
    stager = run_path(str(stage))
    before_patch, after_patch = (stager["patches"](parts[TURN_CONTROL_PATCH].decode("utf-8").replace("\r\n", "\n"))
                                 for parts in (old_parts, new_parts))
    before_patch.pop(MANAGED_WORKER, None)
    hunks = after_patch.pop(MANAGED_WORKER, None)
    if before_patch != after_patch or not hunks:
        raise LiveError("The turn-control patch changes more than the reviewed managed worker")
    original = workflow.regular(workflow.plain(core / MANAGED_WORKER))
    if workflow.digest(original) != pins[MANAGED_WORKER]:
        raise LiveError("The installed managed worker differs from its recorded bytes")
    updated = stager["apply"](original, hunks, MANAGED_WORKER)
    if workflow.digest(updated) != worker.get("candidate"):
        raise LiveError("The staged managed worker differs from the declared candidate")
    compile(updated, MANAGED_WORKER, "exec")
    return {MANAGED_WORKER: updated}


def stage_commentary_update(project, core, old_parts, new_parts, pins):
    """Accept only the known commentary transition and stage its exact runtime bytes."""
    new_hashes = {name: workflow.digest(new_parts[name]) for name in COMMENTARY_MATERIAL}
    if workflow.inputs_hash(new_hashes) != COMMENTARY_MATERIAL_SHA256:
        raise LiveError("The commentary core package differs from the reviewed transition")
    if workflow.digest(old_parts[COMMENTARY_STAGER]) != COMMENTARY_STAGER_OLD:
        raise LiveError("The previous commentary patch engine differs from its reviewed version")
    engine = workflow.plain(project / COMMENTARY_STAGER)
    if workflow.digest(workflow.regular(engine)) not in {COMMENTARY_STAGER_OLD, new_hashes[COMMENTARY_STAGER]}:
        raise LiveError("The local commentary patch engine differs from the reviewed source")
    stager = run_path(str(engine))
    proposed_pins = dict(pins)
    replacements = {}
    for prefix, affected in COMMENTARY_FAMILIES.items():
        manifest = prefix + "/manifest.json"
        patch = prefix + "/core.patch"
        old_manifest, new_manifest = (json.loads(parts[manifest]) for parts in (old_parts, new_parts))
        old_entries, new_entries = old_manifest["files"], new_manifest["files"]
        before_patch, after_patch = (stager["patches"](parts[patch].decode("utf-8").replace("\r\n", "\n"))
                                     for parts in (old_parts, new_parts))
        if before_patch.keys() != old_entries.keys() or after_patch.keys() != new_entries.keys():
            raise LiveError("The commentary patch and manifest cover different files")
        for name in sorted(affected):
            previous = old_entries.pop(name, None)
            current = new_entries.pop(name, None)
            before_patch.pop(name, None)
            hunks = after_patch.pop(name, None)
            if not isinstance(current, dict) or not hunks or "candidate" not in current:
                raise LiveError(f"The commentary runtime entry is missing: {name}")
            if previous is None:
                if set(current) != {"baseline", "candidate"} or name in pins:
                    raise LiveError(f"Unexpected commentary runtime addition: {name}")
                expected = current["baseline"]
            else:
                transition = current.get("upgrade")
                if (set(current) != {"baseline", "candidate", "upgrade"}
                        or current["baseline"] != previous.get("baseline")
                        or not isinstance(transition, dict) or set(transition) != {"from", "patch"}
                        or transition["from"] != previous.get("candidate")
                        or transition["from"] != pins.get(name)):
                    raise LiveError(f"The commentary upgrade does not match the installed pin: {name}")
                expected = transition["from"]
                upgrades = stager["patches"](transition["patch"])
                if set(upgrades) != {name}:
                    raise LiveError(f"The commentary upgrade changes unexpected files: {name}")
                hunks = upgrades[name]
            raw = workflow.regular(workflow.plain(core / name))
            if workflow.digest(raw) != expected:
                raise LiveError(f"The commentary runtime preimage changed: {name}")
            updated = stager["apply"](raw, hunks, name)
            if workflow.digest(updated) != current["candidate"]:
                raise LiveError(f"The staged commentary runtime hash differs: {name}")
            compile(updated, name, "exec")
            proposed_pins[name] = expected
            replacements[name] = updated
        if old_manifest != new_manifest or before_patch != after_patch:
            raise LiveError(f"The commentary transition changes unrelated core files: {prefix}")
    return proposed_pins, replacements


def _stage_picker_update(project, core, old_parts, new_parts, pins):
    """Prepare only the two reviewed in-place upgrades and the packaged helper."""
    prefix = "source/hermes-model-speed/"
    manifest = prefix + "manifest.json"
    before, after = (json.loads(parts[manifest]) for parts in (old_parts, new_parts))
    engine = workflow.plain(project / COMMENTARY_STAGER)
    if not workflow.regular(engine) == old_parts[COMMENTARY_STAGER] == new_parts[COMMENTARY_STAGER]:
        raise LiveError("The installed picker patch engine differs from the reviewed source")
    stager = run_path(str(engine))

    def preimage(name, expected):
        data = workflow.regular(workflow.plain(core / name))
        if workflow.digest(data) != expected or pins.get(name) != expected:
            raise LiveError(f"The picker runtime differs from its installed pin: {name}")
        return data

    replacements = {}
    for name in sorted(PICKER_UPGRADES):
        previous = before["files"].pop(name)
        current = after["files"].pop(name)
        upgrade = current["upgrade"]
        if previous["baseline"] != current["baseline"] or previous["candidate"] != upgrade["from"]:
            raise LiveError(f"Incorrect picker upgrade base: {name}")
        edits = stager["patches"](upgrade["patch"])
        if set(edits) != {name}:
            raise LiveError(f"Unexpected picker upgrade target: {name}")
        data = stager["apply"](preimage(name, upgrade["from"]), edits[name], name)
        if workflow.digest(data) != current["candidate"]:
            raise LiveError(f"Incorrect picker upgrade result: {name}")
        replacements[name] = data
    previous, current = before.pop("helper"), after.pop("helper")
    if (before != after or previous["target"] != PICKER_HELPER or current["target"] != PICKER_HELPER
            or current["source"] != previous["source"] or previous["candidate"] != current["baseline"]):
        raise LiveError("Unexpected picker manifest change")
    source = prefix + current["source"]
    if (preimage(PICKER_HELPER, current["baseline"]) != old_parts[source]
            or workflow.digest(new_parts[source]) != current["candidate"]):
        raise LiveError("Incorrect picker helper bytes")
    replacements[PICKER_HELPER] = new_parts[source]
    for name, data in replacements.items():
        compile(data, name, "exec")
    return replacements


def _stage_dialog_update(project, core, old_parts, new_parts, pins):
    """Reconstruct only the reviewed transition, using the existing local patch reader."""
    engine = workflow.plain(project / COMMENTARY_STAGER)
    # The new reader also accepts older pinned installations. This transition
    # has its own single-step patches, so use the reviewed local reader only.
    if workflow.regular(engine) not in (old_parts[COMMENTARY_STAGER], new_parts[COMMENTARY_STAGER]):
        raise LiveError("The dialog patch reader differs from the reviewed source")
    stager = run_path(str(engine))
    expected, replacements = dict(pins), {}
    for prefix, targets in DIALOG_FAMILIES.items():
        manifest = prefix + "/manifest.json"
        before, after = (json.loads(parts[manifest])["files"] for parts in (old_parts, new_parts))
        full = stager["patches"](new_parts[prefix + "/core.patch"].decode("utf-8").replace("\r\n", "\n"))
        changed = {name for name in before.keys() | after.keys() if before.get(name) != after.get(name)}
        if changed != targets or full.keys() != after.keys():
            raise LiveError(f"Unexpected dialog patch coverage: {prefix}")
        for name in sorted(targets):
            entry = after[name]
            if name in DIALOG_ADDITIONS:
                if name in before or name in pins or set(entry) != {"baseline", "candidate"}:
                    raise LiveError(f"Unexpected dialog module preimage: {name}")
                expected[name] = entry["baseline"]
                hunks = full[name]
            else:
                upgrade = entry["upgrade"]
                if (before[name]["baseline"] != entry["baseline"]
                        or before[name]["candidate"] != upgrade["from"] or pins.get(name) != upgrade["from"]):
                    raise LiveError(f"Incorrect dialog upgrade base: {name}")
                patch = stager["patches"](upgrade["patch"])
                if set(patch) != {name}:
                    raise LiveError(f"Unexpected dialog upgrade target: {name}")
                hunks = patch[name]
            raw = workflow.regular(workflow.plain(core / name))
            if not hunks or workflow.digest(raw) != expected[name]:
                raise LiveError(f"The dialog runtime preimage changed: {name}")
            updated = stager["apply"](raw, hunks, name)
            if workflow.digest(updated) != entry["candidate"]:
                raise LiveError(f"Incorrect dialog upgrade result: {name}")
            replacements[name] = updated
    for target, source in DIALOG_HELPERS.items():
        current = workflow.regular(workflow.plain(core / target))
        if current != old_parts[source] or workflow.digest(current) != pins.get(target):
            raise LiveError(f"The continuation helper differs from the installed base: {target}")
        replacements[target] = new_parts[source]
    for name, data in replacements.items():
        compile(data, name, "exec")
    return expected, replacements


def stage_core_updates(project, core, old_parts, new_parts, pins):
    bundles = tuple(workflow.inputs_hash({k: workflow.digest(v) for k, v in parts.items()})
                    for parts in (old_parts, new_parts))
    if bundles == DIALOG_BUNDLES:
        return _stage_dialog_update(project, core, old_parts, new_parts, pins)
    if bundles == PICKER_BUNDLES:
        return pins, _stage_picker_update(project, core, old_parts, new_parts, pins)
    if bundles in (HELPER_BUNDLES, STOP_HELPER_BUNDLES):
        replacements = {}
        for target, source in REVIEWED_HELPERS.items():
            if bundles == STOP_HELPER_BUNDLES and target != "tui_gateway/hcv_stop_tree.py":
                continue
            current = workflow.regular(workflow.plain(core / target))
            if current != old_parts[source] or workflow.digest(current) != pins.get(target):
                raise LiveError(f"The reviewed helper differs from the installed base: {target}")
            compile(new_parts[source], target, "exec")
            replacements[target] = new_parts[source]
        return pins, replacements

    changes = {name for name in old_parts.keys() | new_parts.keys() if old_parts.get(name) != new_parts.get(name)}
    replacements = {}
    if changes & COMMENTARY_MATERIAL:
        if not COMMENTARY_MATERIAL <= changes or not COMMENTARY_MATERIAL <= old_parts.keys() & new_parts.keys():
            raise LiveError("The commentary runtime transition is incomplete")
        pins, replacements = stage_commentary_update(project, core, old_parts, new_parts, pins)
        changes -= COMMENTARY_MATERIAL
    if changes:
        # stage_worker_update retains its exact managed-worker-only review.
        for_worker = {name: old_parts[name] for name in old_parts if name in COMMENTARY_MATERIAL}
        replacements.update(stage_worker_update(project, core, old_parts, {**new_parts, **for_worker}, pins))
    return pins, replacements


def file_plan(project, state, root, base, *, companion=None):
    desktop, agent = installed_package_roots(root)
    core = root / "hermes-agent"

    def create(old, new, files, receipt):
        workspace = workflow.plain(Path(receipt["workspace"]))
        _, _, agents, _ = workflow.read_archive(workspace, Path(receipt["archive"]), receipt["archive_sha256"])
        old_tree = builder.load_base(state / "bases", old["id"])
        previous = plans._old_archive(old_tree, old, plans._base_archive(project, state, old, None))
        old_digest, _ = plans.describe_core(previous.members, previous.agents)
        new_digest, _ = plans.describe_core(files, agents)
        pins = dict(old["core_files"])
        replacements = {}
        if old_digest != new_digest:
            pins, replacements = stage_core_updates(project, core, plans.core_parts(previous.members, previous.agents),
                                                    plans.core_parts(files, agents), pins)
        evidence = plans.ActiveCore(old_digest, new_digest, pins, replacements)
        preimages = companion.preimages if companion else None
        verified = plans.make_plan(project, state, desktop, agent, core, active_core=evidence,
                                   project_before=preimages)(old, new, files, receipt)
        changes = [item for item in verified if not item["target"].is_relative_to(core)
                   or item["target"].relative_to(core).as_posix() in replacements]
        if companion:
            changes.extend(companion.plan(receipt))
        return changes

    return create


def probe_isolated(project, archive, desktop_version, agent_version, *, token, sandbox):
    from release_queue_live_job import run

    entry = workflow.plain(project / "verification/release-queue-live-probe.mjs")
    env = {key: value for key, value in os.environ.items()
           if not key.upper().startswith(("GIT_", "HCV_", "NODE_", "PYTHON", "ELECTRON_"))}
    env.update(HCV_RELEASE_PROBE_ROOT=str(sandbox), HCV_RELEASE_PROBE_TOKEN=token)
    options = quiet_options()
    try:
        result = run([workflow.tool("node"), str(entry), str(project), str(archive),
                      desktop_version, agent_version], cwd=project, env=env,
                     startupinfo=options["startupinfo"], timeout=85)
    except subprocess.TimeoutExpired as error:
        raise LiveError("The isolated Hermes activation timed out") from error
    try:
        summary = json.loads(result.stdout)
    except ValueError as error:
        raise LiveError("The isolated activation returned no readable proof") from error
    if result.returncode or summary.get("passed") is not True:
        raise LiveError("The isolated Hermes could not confirm activation. See " +
                        str(summary.get("evidenceFile", sandbox)))
    evidence_path = workflow.plain(Path(summary["evidenceFile"]))
    if not evidence_path.is_relative_to(sandbox):
        raise LiveError("The activation proof is outside its private profile")
    evidence = workflow.read_json(evidence_path)
    observed = evidence["desktop"]["activation"]["version"]
    agents = evidence["gateway"]["plugins_list"]["plugins"]
    loaded = [item for item in agents if item.get("name") == PLUGIN_ID
              and item.get("enabled") is True and not item.get("load_error")]
    if (observed != desktop_version or len(loaded) != 1 or loaded[0]["version"] != agent_version
            or evidence["gateway"]["state"] != "ready"
            or evidence["gateway_stop"]["status"] != "planned_stop"):
        raise LiveError("Activation proof does not match the exact release or did not stop cleanly")
    return {"desktop_loaded": True, "gateway_ready": True, "installed_components_verified": True,
            "desktop_version": observed, "agent_version": agent_version, "scope": "isolated",
            "managed_worker_sha256": evidence["gateway"].get("managed_worker_sha256"),
            "evidence": str(evidence_path), "evidence_sha256": workflow.digest(workflow.regular(evidence_path))}


def verify_working_launch(host, expected, began, old_ids):
    marker = workflow.plain(Path(os.environ["APPDATA"]) / "Hermes/plugin-files/data" / PLUGIN_ID / "loaded-version.json")
    deadline = time.monotonic() + 72
    last = "Hermes has not yet reported activation"
    while time.monotonic() < deadline:
        try:
            report = workflow.read_json(marker)
            stamp = datetime.fromisoformat(report["loadedAt"].replace("Z", "+00:00"))
            if report["version"] == expected["version"] and stamp >= began:
                agent = host.read("loaded", timeout=10)
                if agent["version"] == expected["agent_version"] and agent["instance_id"] not in old_ids:
                    return {"version": report["version"], "loaded_at": report["loadedAt"],
                            "agent": agent["version"], "gateway": "ready"}
            last = "The working window or gateway has not yet reported the exact new version"
        except (LiveError, workflow.WorkflowError, OSError, ValueError, KeyError) as error:
            last = str(error)
        time.sleep(0.75)
    raise LiveError(last)


def install(project, state, store, request_install, *, request=None):
    config = workflow.read_json(state / "live.json")
    maintenance = Maintenance(project, state, config, store, probe_isolated)
    host = maintenance.host
    with project_owner(project, state):
        if not maintenance.marker.exists():
            pending = store.pending_install()
            if request is not None and (pending is None or pending["id"] != request):
                return request_install(project, state, store, request=request)
            intent = pending or store.freeze()
            if intent is None:
                return {"status": "no_submitted_changes"}
            request = intent["id"]
            ready = store.candidate(intent["selection"]["key"])
            if ready is None or ready["state"] != "ready" or ready["details"].get("retry_pending") is True:
                return request_install(project, state, store, request=request)
            try:
                assert_desktop_closed(host)
            except LiveError as error:
                return {"status": "waiting_for_exit", "request": request, "reason": str(error)}
        intent = store.pending_install()
        if request and not intent:
            intent = store.installed(request)
        maintenance.companion = desktop_b2.for_intent(state, maintenance.root / "hermes-agent", intent)
        plan = file_plan(project, state, maintenance.root, store.current_base(), companion=maintenance.companion)
        assert_setup_not_staged(maintenance.root)
        snapshot = host.read("inspect")
        if snapshot["unavailable"] or any(owner["active_agents"] or owner["active_items"]
                                          for owner in snapshot["owners"]):
            raise LiveError("A working Hermes profile is active or could not be checked")
        old_ids = {owner["instance_id"] for owner in snapshot["owners"]}
        with host.native_update():
            try:
                result = request_install(project, state, store, maintenance=maintenance, plan=plan, request=request)
            except installer.InstallError as error:
                if error.status != "rolled_back":
                    raise
                result = {"status": "rolled_back", "reason": str(error)}
        if result["status"] not in {"committed", "rolled_back"}:
            return result
        if maintenance.marker.exists() or maintenance.permit.exists():
            raise LiveError("The working launch is still protected by an open maintenance journal")
        expected = store.current_base()
        began = datetime.now(timezone.utc)
        try:
            exe = workflow.plain(maintenance.root / DESKTOP)
            if not exe.is_file():
                raise LiveError("The registered Hermes desktop application is missing")
            subprocess.Popen([str(exe)], cwd=exe.parent, stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            observed = verify_working_launch(host, expected, began, old_ids)
            maintenance._verify_core(expected)
        except (OSError, LiveError) as error:
            return {**result, "status": "activation_pending", "version": expected["version"],
                    "reason": str(error)}
        report = {**result, "status": "installed" if result["status"] == "committed" else "rolled_back",
                  "working": observed}
        workflow.write_json(state / "last-working-activation.json", report)
        return report
