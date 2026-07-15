import json
import re
from typing import Tuple

from chatty_rest.config import Settings
from chatty_rest.llm.base import LLMMessage, LLMProvider


class PhraseGeneratorPass:
    def __init__(
        self,
        provider: LLMProvider,
        settings: Settings,
    ) -> None:
        self._provider = provider
        self._settings = settings
        self._generate_template = (settings.prompts_dir / "phrase_generate.txt").read_text(encoding="utf-8")
        self._select_template = (settings.prompts_dir / "phrase_select.txt").read_text(encoding="utf-8")

    def run(self, history_phrases: list[str]) -> Tuple[str, str, list[str]]:
        # Step 1: Generate 10 phrases
        history_text = "\n".join(f"- {p}" for p in history_phrases) if history_phrases else "(No history)"
        generate_prompt = self._generate_template.replace("{history}", history_text)
        
        generate_resp = self._provider.complete_sync(
            messages=[LLMMessage(role="user", content=generate_prompt)],
            temperature=0.8,
            json_mode=True,
        )
        
        try:
            phrases = json.loads(generate_resp.content)
        except json.JSONDecodeError:
            match = re.search(r'\[.*\]', generate_resp.content, re.DOTALL)
            if match:
                phrases = json.loads(match.group(0))
            else:
                phrases = []

        if isinstance(phrases, dict) and "phrases" in phrases:
            phrases = phrases["phrases"]
            
        if not isinstance(phrases, list) or not phrases:
            raise ValueError(f"Failed to generate phrases from LLM. Output was: {generate_resp.content}")
            
        phrases_list_text = "\n".join(f"{i+1}. {p}" for i, p in enumerate(phrases))
        
        # Step 2: Select the best phrase
        select_prompt = self._select_template.replace("{phrases}", phrases_list_text)
        
        select_resp = self._provider.complete_sync(
            messages=[LLMMessage(role="user", content=select_prompt)],
            temperature=0.2,
            json_mode=True,
        )
        
        try:
            result = json.loads(select_resp.content)
        except json.JSONDecodeError:
            match = re.search(r'\{.*\}', select_resp.content, re.DOTALL)
            if match:
                result = json.loads(match.group(0))
            else:
                raise ValueError(f"Failed to parse selected phrase from LLM. Output was: {select_resp.content}")

        phrase_text = result.get("phrase", "")
        if not phrase_text:
             phrase_text = str(phrases[0])
        translation = result.get("translation", "")
        examples = result.get("examples", [])
        return phrase_text, translation, examples
