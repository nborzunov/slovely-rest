from __future__ import annotations

from chatty_rest.constants import (
    LEVELS,
    PRONOUNS,
    TOPICS,
    default_correction_mode_for_level,
    voice_speed_value,
)
from chatty_rest.models import CorrectionResult, Mistake
from chatty_rest.pipeline.correction import (
    cap_displayed_mistakes,
    filter_mistakes_by_mode,
    filter_punctuation_mistakes,
    is_punctuation_only_mistake,
)


def _mistake(
    *,
    span: str = "a",
    fix: str = "b",
    type_: str = "grammar",
    severity: str = "critical",
) -> Mistake:
    return Mistake(
        span=span,
        fix=fix,
        type=type_,
        explanation="x",
        severity=severity,  # type: ignore[arg-type]
    )


def test_is_punctuation_only_mistake() -> None:
    assert is_punctuation_only_mistake("Kako si.", "Kako si")
    assert not is_punctuation_only_mistake("sem", "sem")


def test_filter_punctuation_mistakes() -> None:
    correction = CorrectionResult(
        original="x",
        corrected="y",
        mistakes=[
            _mistake(span="a.", fix="a", type_="punctuation"),
            _mistake(span="sem", fix="smo"),
        ],
    )
    filtered = filter_punctuation_mistakes(correction)
    assert len(filtered.mistakes) == 1
    assert filtered.mistakes[0].span == "sem"


def test_filter_mistakes_by_mode_critical_only() -> None:
    correction = CorrectionResult(
        original="x",
        corrected="y",
        mistakes=[
            _mistake(severity="minor"),
            _mistake(severity="critical", span="b", fix="c"),
        ],
    )
    filtered = filter_mistakes_by_mode(correction, "critical")
    assert len(filtered.mistakes) == 1
    assert filtered.mistakes[0].severity == "critical"


def test_cap_displayed_mistakes_prioritizes_critical() -> None:
    correction = CorrectionResult(
        original="x",
        corrected="y",
        mistakes=[
            _mistake(severity="minor", span=f"m{i}", fix=f"f{i}")
            for i in range(4)
        ]
        + [_mistake(severity="critical", span="crit", fix="fix")],
    )
    capped = cap_displayed_mistakes(correction, limit=3)
    assert len(capped.mistakes) == 3
    assert any(m.span == "crit" for m in capped.mistakes)


def test_default_correction_mode_for_level() -> None:
    assert default_correction_mode_for_level("beginner") == "comprehensive"
    assert default_correction_mode_for_level("advanced") == "critical"


def test_voice_speed_value() -> None:
    assert voice_speed_value("slow") < voice_speed_value("fast")


def test_constants_non_empty() -> None:
    assert LEVELS and PRONOUNS and TOPICS
