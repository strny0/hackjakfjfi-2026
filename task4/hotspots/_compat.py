"""Old module paths (before the split into analysis/, io/, report/ and server/) kept importable.

Most old paths are plain sys.modules aliases. A package that took an old module's name (hotspots.io, .report,
.server) and a module that was split in two (hotspots.readings, .deliverables) can't be an alias, so `forward`
makes it read and write the names of the modules that now hold them: monkeypatch.setattr on the old path then
lands in the module that uses the name, and its undo restores it there.
"""
from __future__ import annotations

import sys
import types


class _Forward(types.ModuleType):
    def __getattr__(self, name):
        for m in vars(self).get("_owners", ()):
            if name in vars(m):
                return vars(m)[name]
        raise AttributeError(f"module {self.__name__!r} has no attribute {name!r}")

    def __setattr__(self, name, value):
        if not name.startswith("__") and not isinstance(value, types.ModuleType):
            for m in vars(self).get("_owners", ()):
                if name in vars(m):
                    if name not in vars(self):
                        vars(self).setdefault("_saved", {}).setdefault(name, (m, vars(m)[name]))
                        setattr(m, name, value)
                        return
                    setattr(m, name, value)
                    break
        super().__setattr__(name, value)

    def __delattr__(self, name):
        # monkeypatch undoes a write-through by deleting the name: put the owner's original value back.
        if name in vars(self):
            super().__delattr__(name)
        elif name in vars(self).get("_saved", {}):
            m, value = vars(self)["_saved"].pop(name)
            setattr(m, name, value)
        elif not any(name in vars(m) for m in vars(self).get("_owners", ())):
            raise AttributeError(f"module {self.__name__!r} has no attribute {name!r}")


def forward(name: str, *owners: types.ModuleType) -> None:
    """Make module `name` resolve its missing names in `owners`, first owner first, and write through to them."""
    mod = sys.modules[name]
    mod.__class__ = _Forward
    mod._owners = owners
