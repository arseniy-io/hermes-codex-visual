"""Opt-in local Desktop companion for the reviewed 0.15.144 installation.

A normal plugin request never updates Desktop. The approved materials must be
staged separately under the frozen request ID. Recovery uses the same pins.
"""

from io import BytesIO
import json
import re
from zipfile import ZipFile

import release_workflow as workflow
from release_queue_store import QueueError


SELECTION = "44e21a9f04f2215cd2d6346952d3924ed86ae24ba893e9b071049a640ad79bc1"
ARCHIVE = "ff671715b3a9d8fe9464f2a54b59da6f113a646963efb97bc034fd98172146fe"
RENDERER = "337da06fa8eef4d0add6849a5dfecf3d3c1ad219b4e4644cebce03faf24eefe0"
DELTA = "5360cdd9282a408facc257c100f05e6f0884bac34f7bd34ad9788b14f98d4845"
# Four verification files from review143@2 already in the shared project.
PREIMAGES = "04a1efc5d207f3de0d78963b56f36bfd58025bbea978dda7e3ce68bd32f168b8"
TREES = ("dist", "release/win-unpacked/resources/app.asar.unpacked/dist")
STORE = "src/store/composer-queue.ts"


def pinned(path, checksum):
    data = workflow.regular(path)
    if workflow.digest(data) != checksum:
        raise QueueError(f"Unverified Desktop companion file: {path.name}")
    return data


def for_intent(state, core, intent):
    if not intent or intent["selection"]["key"] != SELECTION:
        return None
    if not re.fullmatch("[0-9a-f]{32}", intent["id"]):
        raise QueueError("Invalid Desktop approval ID")
    folder = workflow.plain(state / "desktop-b2" / intent["id"])
    if not folder.exists():
        return None
    return Companion(folder, core / "apps/desktop")


class Companion:
    def __init__(self, folder, desktop):
        self.folder = folder
        self.desktop = desktop
        self.preimages = json.loads(pinned(folder / "other.json", PREIMAGES))
        delta = json.loads(pinned(folder / "desktop-delta.json", DELTA))
        self.targets = {desktop / workflow.safe_name(k): pins for k, pins in delta.items()}

    def plan(self, receipt):
        if receipt["selection_key"] != SELECTION or receipt["archive_sha256"] != ARCHIVE:
            raise QueueError("Desktop approval belongs to a different plugin")
        with ZipFile(BytesIO(pinned(self.folder / "renderer.zip", RENDERER))) as archive:
            changes = []
            for target, (before, after) in self.targets.items():
                name = target.relative_to(self.desktop).as_posix()
                if name == STORE:
                    data = pinned(self.folder / "composer-queue.ts", after)
                else:
                    prefix = next(tree for tree in TREES if name.startswith(tree + "/"))
                    data = archive.read("renderer/" + name[len(prefix) + 1:])
                current = workflow.regular(target, missing=True)
                if (workflow.digest(data) != after or
                        (None if current is None else workflow.digest(current)) != before):
                    raise QueueError(f"Unexpected Desktop queue update bytes: {name}")
                changes.append({"target": target, "before": before, "after": data})
            return changes

    def verify(self, expected, version):
        # The journal verifies content, absence and metadata for every changed
        # path. Also verify the unchanged assets referenced by the new index.
        for target, pins in self.targets.items():
            if target not in expected or expected[target] != pins[int(version == "new")]:
                raise QueueError("Desktop plan differs from the approved release")
        with ZipFile(BytesIO(pinned(self.folder / "renderer.zip", RENDERER))) as archive:
            entries = json.loads(archive.read("manifest.json"))["renderer"]
        for tree in TREES:
            for name, checksum in entries.items():
                path = self.desktop / tree / workflow.safe_name(name)
                if path not in self.targets:
                    pinned(path, checksum)
