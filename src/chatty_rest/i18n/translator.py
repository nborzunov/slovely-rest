from __future__ import annotations

import json
from pathlib import Path


class Translator:
    def __init__(self, locales_dir: Path) -> None:
        self._locales_dir = locales_dir
        self._cache: dict[str, dict[str, str]] = {}
        self._load_all()

    def _load_all(self) -> None:
        for path in self._locales_dir.glob("*.json"):
            lang = path.stem
            self._cache[lang] = json.loads(path.read_text(encoding="utf-8"))

    def available_locales(self) -> list[str]:
        return sorted(self._cache.keys())

    def has_locale(self, lang: str) -> bool:
        return lang in self._cache

    def supported_explanation_languages(self) -> list[str]:
        return ["en", "ru", "sl"]

    def t(self, lang: str, key: str, **params: str) -> str:
        locale = self._cache.get(lang) or self._cache.get("en", {})
        text = locale.get(key) or self._cache.get("en", {}).get(key, key)
        if params:
            return text.format(**params)
        return text
