from __future__ import annotations

from dataclasses import replace

import pytest

from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.config import Settings
from chatty_rest.stt.runtime_provider import _create_stt_impl


def test_local_stt_requires_flag(settings: Settings, store: Store) -> None:
    disabled = replace(settings, stt_provider="local", stt_local_enabled=False)
    runtime = RuntimeConfig(store, disabled, cache_ttl_seconds=0)
    with pytest.raises(ValueError, match="STT_LOCAL_ENABLED"):
        _create_stt_impl("local", disabled, store, runtime)
