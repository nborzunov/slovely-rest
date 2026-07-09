from __future__ import annotations

import re

from chatty_rest.config import Settings
from chatty_rest.constants import InputSource, Pronouns
from chatty_rest.core.request_context import RequestContext
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.llm.base import LLMMessage, LLMProvider, parse_json_content
from chatty_rest.models import CorrectionResult, Mistake
from chatty_rest.pipeline.pronouns import format_previous_assistant_message, pronouns_instruction

_TEXT_PUNCTUATION_RULES = (
    "- This is conversational chat, not formal writing. Do NOT flag missing or optional "
    "terminal punctuation (periods, question marks, exclamation marks at the end) or "
    "sentence-start capitalization."
    "- Do NOT flag punctuation unless incorrect punctuation clearly changes meaning or "
    "causes ambiguity."
    "- Never report mistakes with type \"punctuation\" for terminal punctuation or "
    "capitalization alone."
)
_VOICE_PUNCTUATION_RULES = (
    "- Input is from speech-to-text transcription. Do NOT flag missing, incorrect, "
    "or inconsistent punctuation or capitalization. Never report mistakes with type "
    '"punctuation" for this input.'
)
_VOICE_STT_GUARD_RULES = (
    "- Input is from speech-to-text transcription. Do NOT flag mistakes plausibly caused "
    "by mishearing (wrong but phonetically similar word) unless the error clearly changes "
    "meaning in context."
)


class CorrectionPass:
    def __init__(
        self,
        provider: LLMProvider,
        settings: Settings,
        runtime_config: RuntimeConfig | None = None,
    ) -> None:
        self._provider = provider
        self._settings = settings
        self._runtime_config = runtime_config
        self._template = (settings.prompts_dir / "correction.txt").read_text(encoding="utf-8")

    def _punctuation_rules(self, input_source: InputSource) -> str:
        if input_source == "voice":
            return _VOICE_PUNCTUATION_RULES
        return _TEXT_PUNCTUATION_RULES

    def _stt_guard_rules(self, input_source: InputSource) -> str:
        if input_source == "voice":
            return _VOICE_STT_GUARD_RULES
        return ""

    def _build_prompt(
        self,
        *,
        user_message: str,
        level: str,
        corrections_mode: str,
        explanation_lang: str,
        pronouns: Pronouns = "they",
        previous_assistant_message: str | None = None,
        input_source: InputSource = "text",
    ) -> str:
        return self._template.format(
            user_message=user_message,
            level=level,
            corrections_mode=corrections_mode,
            explanation_lang=explanation_lang,
            punctuation_rules=self._punctuation_rules(input_source),
            stt_guard_rules=self._stt_guard_rules(input_source),
            pronouns_instruction=pronouns_instruction(pronouns),
            previous_assistant_message=format_previous_assistant_message(
                previous_assistant_message
            ),
        )

    def run(
        self,
        *,
        user_message: str,
        level: str,
        corrections_mode: str,
        explanation_lang: str,
        pronouns: Pronouns = "they",
        previous_assistant_message: str | None = None,
        user_id: int | None = None,
        input_source: InputSource = "text",
        request_context: RequestContext | None = None,
    ) -> CorrectionResult:
        prompt = self._build_prompt(
            user_message=user_message,
            level=level,
            corrections_mode=corrections_mode,
            explanation_lang=explanation_lang,
            pronouns=pronouns,
            previous_assistant_message=previous_assistant_message,
            input_source=input_source,
        )
        response = self._provider.complete_sync(
            [LLMMessage(role="user", content=prompt)],
            temperature=self._settings.correction_temperature,
            json_mode=True,
            user_id=user_id,
            pass_type="correction",
            request_id=request_context.request_id if request_context else None,
            practice_turn_id=request_context.practice_turn_id
            if request_context
            else None,
            timeout=request_context.remaining_ms() / 1000.0 if (request_context and request_context.remaining_ms() is not None) else None,
        )
        data = parse_json_content(response.content)
        return CorrectionResult.model_validate(data)

    async def run_async(
        self,
        *,
        user_message: str,
        level: str,
        corrections_mode: str,
        explanation_lang: str,
        pronouns: Pronouns = "they",
        previous_assistant_message: str | None = None,
        user_id: int | None = None,
        input_source: InputSource = "text",
        request_context: RequestContext | None = None,
    ) -> CorrectionResult:
        prompt = self._build_prompt(
            user_message=user_message,
            level=level,
            corrections_mode=corrections_mode,
            explanation_lang=explanation_lang,
            pronouns=pronouns,
            previous_assistant_message=previous_assistant_message,
            input_source=input_source,
        )
        response = await self._provider.complete(
            [LLMMessage(role="user", content=prompt)],
            temperature=(
                self._runtime_config.correction_temperature
                if self._runtime_config
                else self._settings.correction_temperature
            ),
            json_mode=True,
            user_id=user_id,
            pass_type="correction",
            request_id=request_context.request_id if request_context else None,
            practice_turn_id=request_context.practice_turn_id
            if request_context
            else None,
            request_context=request_context,
        )
        data = parse_json_content(response.content)
        return CorrectionResult.model_validate(data)


def _normalize_for_punctuation_compare(text: str) -> str:
    without_punctuation = re.sub(r"[^\w\s]", "", text, flags=re.UNICODE)
    return " ".join(without_punctuation.lower().split())


def is_punctuation_only_mistake(span: str, fix: str) -> bool:
    return span != fix and (
        _normalize_for_punctuation_compare(span)
        == _normalize_for_punctuation_compare(fix)
    )


def filter_punctuation_mistakes(correction: CorrectionResult) -> CorrectionResult:
    filtered = [
        mistake
        for mistake in correction.mistakes
        if mistake.type != "punctuation" and not is_punctuation_only_mistake(mistake.span, mistake.fix)
    ]
    return CorrectionResult(
        original=correction.original,
        corrected=correction.corrected,
        mistakes=filtered,
    )


def filter_mistakes_by_mode(
    correction: CorrectionResult,
    mode: str,
) -> CorrectionResult:
    if mode == "comprehensive":
        return correction
    filtered = [m for m in correction.mistakes if m.severity == "critical"]
    return CorrectionResult(
        original=correction.original,
        corrected=correction.corrected,
        mistakes=filtered,
    )


def cap_displayed_mistakes(
    correction: CorrectionResult,
    limit: int = 3,
) -> CorrectionResult:
    if len(correction.mistakes) <= limit:
        return correction
    ordered: list[Mistake] = sorted(
        correction.mistakes,
        key=lambda mistake: (0 if mistake.severity == "critical" else 1),
    )
    return CorrectionResult(
        original=correction.original,
        corrected=correction.corrected,
        mistakes=ordered[:limit],
    )
