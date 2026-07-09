from __future__ import annotations

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.request_context import RequestContext
from chatty_rest.constants import TOPIC_DESCRIPTIONS, Pronouns, Topic
from chatty_rest.llm.base import LLMMessage, LLMProvider
from chatty_rest.models import HistoryMessage
from chatty_rest.pipeline.pronouns import pronouns_instruction


class ConversationPass:
    def __init__(
        self,
        provider: LLMProvider,
        settings: Settings,
        runtime_config: RuntimeConfig | None = None,
    ) -> None:
        self._provider = provider
        self._settings = settings
        self._runtime_config = runtime_config
        self._template = (settings.prompts_dir / "conversation.txt").read_text(encoding="utf-8")
        self._opener_template = (settings.prompts_dir / "opener.txt").read_text(encoding="utf-8")

    def _conversation_temperature(self) -> float:
        if self._runtime_config is not None:
            return self._runtime_config.conversation_temperature
        return self._settings.conversation_temperature

    def _format_history(self, history: list[HistoryMessage]) -> str:
        if not history:
            return "(no prior messages)"
        lines = []
        for msg in history:
            speaker = "Learner" if msg.role == "user" else "Chatty"
            lines.append(f"{speaker}: {msg.content}")
        return "\n".join(lines)

    def _topic_description(self, topic: Topic) -> str:
        return TOPIC_DESCRIPTIONS[topic]

    def _pronouns_instruction(self, pronouns: Pronouns) -> str:
        return pronouns_instruction(pronouns)

    def _resolve_topic_description(
        self, topic: str, topic_description: str | None
    ) -> str:
        if topic_description:
            return topic_description
        return self._topic_description(topic)  # type: ignore[arg-type]

    def run(
        self,
        *,
        user_message: str,
        level: str,
        topic: str,
        pronouns: Pronouns,
        history: list[HistoryMessage],
        topic_description: str | None = None,
        user_id: int | None = None,
        request_context: RequestContext | None = None,
    ) -> str:
        prompt = self._template.format(
            level=level,
            topic=topic,
            topic_description=self._resolve_topic_description(topic, topic_description),
            pronouns_instruction=self._pronouns_instruction(pronouns),
            history=self._format_history(history),
            user_message=user_message,
        )
        response = self._provider.complete_sync(
            [LLMMessage(role="user", content=prompt)],
            temperature=self._conversation_temperature(),
            user_id=user_id,
            pass_type="conversation",
            request_id=request_context.request_id if request_context else None,
            practice_turn_id=request_context.practice_turn_id
            if request_context
            else None,
            timeout=request_context.remaining_ms() / 1000.0 if (request_context and request_context.remaining_ms() is not None) else None,
        )
        return response.content.strip()

    async def run_async(
        self,
        *,
        user_message: str,
        level: str,
        topic: str,
        pronouns: Pronouns,
        history: list[HistoryMessage],
        topic_description: str | None = None,
        user_id: int | None = None,
        request_context: RequestContext | None = None,
    ) -> str:
        prompt = self._template.format(
            level=level,
            topic=topic,
            topic_description=self._resolve_topic_description(topic, topic_description),
            pronouns_instruction=self._pronouns_instruction(pronouns),
            history=self._format_history(history),
            user_message=user_message,
        )
        response = await self._provider.complete(
            [LLMMessage(role="user", content=prompt)],
            temperature=self._conversation_temperature(),
            user_id=user_id,
            pass_type="conversation",
            request_id=request_context.request_id if request_context else None,
            practice_turn_id=request_context.practice_turn_id
            if request_context
            else None,
            request_context=request_context,
        )
        return response.content.strip()

    async def opener_async(
        self,
        *,
        level: str,
        topic: str,
        pronouns: Pronouns,
        topic_description: str | None = None,
        user_id: int | None = None,
        request_context: RequestContext | None = None,
    ) -> str:
        prompt = self._opener_template.format(
            level=level,
            topic=topic,
            topic_description=self._resolve_topic_description(topic, topic_description),
            pronouns_instruction=self._pronouns_instruction(pronouns),
        )
        response = await self._provider.complete(
            [LLMMessage(role="user", content=prompt)],
            temperature=self._conversation_temperature(),
            user_id=user_id,
            pass_type="opener",
            request_id=request_context.request_id if request_context else None,
            practice_turn_id=request_context.practice_turn_id
            if request_context
            else None,
            request_context=request_context,
        )
        return response.content.strip()
