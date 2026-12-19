"""Git installs keep the agent implementation in the source tree."""

from importlib import import_module


def register(ctx):
    return import_module(".source.usage-backend", __name__).register(ctx)
