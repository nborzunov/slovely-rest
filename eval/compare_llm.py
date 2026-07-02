#!/usr/bin/env python3
"""Compare correction and conversation quality across LLM providers."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EVAL_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(EVAL_DIR))

from llm_runtime import (  # noqa: E402
    SUPPORTED_LLM_PROVIDERS,
    create_llm_provider,
    model_name_for_provider,
)

from chatty_rest.config import Settings  # noqa: E402
from chatty_rest.core.store import Store  # noqa: E402
from chatty_rest.models import HistoryMessage  # noqa: E402
from chatty_rest.pipeline.conversation import ConversationPass  # noqa: E402
from chatty_rest.pipeline.correction import CorrectionPass  # noqa: E402

_EVAL_HISTORY_AT = datetime(2026, 1, 1, tzinfo=timezone.utc)


def load_json(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    return json.loads(path.read_text(encoding="utf-8"))


def parse_history(raw: list[dict] | None) -> list[HistoryMessage]:
    if not raw:
        return []
    return [
        HistoryMessage(role=entry["role"], content=entry["content"], created_at=_EVAL_HISTORY_AT)
        for entry in raw
    ]


def run_correction(
    settings: Settings,
    store: Store,
    providers: list[str],
    dataset: list[dict],
    *,
    explanation_lang: str,
) -> list[dict]:
    rows: list[dict] = []
    for item in dataset:
        row = {
            "id": item["id"],
            "input": item["input"],
            "gold_corrected": item.get("corrected"),
            "gold_mistakes": item.get("mistakes"),
            "results": {},
        }
        for provider in providers:
            llm = create_llm_provider(settings, store, provider=provider)
            correction = CorrectionPass(llm, settings)
            try:
                predicted = correction.run(
                    user_message=item["input"],
                    level=item["level"],
                    corrections_mode="comprehensive",
                    explanation_lang=explanation_lang,
                )
                row["results"][provider] = {
                    "model": model_name_for_provider(settings, provider),
                    "correction": predicted.model_dump(),
                    "error": None,
                }
            except Exception as exc:  # noqa: BLE001
                row["results"][provider] = {
                    "model": model_name_for_provider(settings, provider),
                    "correction": None,
                    "error": str(exc),
                }
        rows.append(row)
        print(f"correction {item['id']} done", file=sys.stderr)
    return rows


def run_conversation(
    settings: Settings,
    store: Store,
    providers: list[str],
    dataset: list[dict],
) -> list[dict]:
    rows: list[dict] = []
    for item in dataset:
        row = {
            "id": item["id"],
            "user_message": item["user_message"],
            "gold_reply": item.get("gold_reply"),
            "notes": item.get("notes"),
            "results": {},
        }
        history = parse_history(item.get("history"))
        for provider in providers:
            llm = create_llm_provider(settings, store, provider=provider)
            conversation = ConversationPass(llm, settings)
            try:
                reply = conversation.run(
                    user_message=item["user_message"],
                    level=item["level"],
                    topic=item["topic"],
                    pronouns=item["pronouns"],
                    history=history,
                    topic_description=item.get("topic_description"),
                )
                row["results"][provider] = {
                    "model": model_name_for_provider(settings, provider),
                    "reply": reply,
                    "error": None,
                }
            except Exception as exc:  # noqa: BLE001
                row["results"][provider] = {
                    "model": model_name_for_provider(settings, provider),
                    "reply": None,
                    "error": str(exc),
                }
        rows.append(row)
        print(f"conversation {item['id']} done", file=sys.stderr)
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description="Compare LLM providers on eval datasets")
    parser.add_argument(
        "--correction-dataset",
        type=Path,
        default=Path(__file__).parent / "dataset.json",
    )
    parser.add_argument(
        "--conversation-dataset",
        type=Path,
        default=Path(__file__).parent / "conversation_dataset.json",
    )
    parser.add_argument(
        "--providers",
        default="gemini,openai",
        help=f"Comma-separated providers ({', '.join(SUPPORTED_LLM_PROVIDERS)})",
    )
    parser.add_argument(
        "--pass-type",
        choices=["correction", "conversation", "both"],
        default="both",
    )
    parser.add_argument("--limit", type=int, default=0, help="Max items per dataset (0 = all)")
    parser.add_argument("--explanation-lang", default="en")
    parser.add_argument(
        "--output",
        type=Path,
        default=Path(__file__).parent / "llm_compare_results.json",
    )
    args = parser.parse_args()

    providers = [part.strip().lower() for part in args.providers.split(",") if part.strip()]
    for provider in providers:
        if provider not in SUPPORTED_LLM_PROVIDERS:
            parser.error(f"Unsupported provider: {provider}")

    settings = Settings.from_env()
    store = Store(settings.database_url)

    correction_data = load_json(args.correction_dataset)
    conversation_data = load_json(args.conversation_dataset)
    if args.limit > 0:
        correction_data = correction_data[: args.limit]
        conversation_data = conversation_data[: args.limit]

    payload: dict = {
        "meta": {
            "providers": providers,
            "pass_type": args.pass_type,
            "correction_dataset": str(args.correction_dataset),
            "conversation_dataset": str(args.conversation_dataset),
            "correction_items": len(correction_data),
            "conversation_items": len(conversation_data),
            "models": {p: model_name_for_provider(settings, p) for p in providers},
        },
        "correction": [],
        "conversation": [],
    }

    if args.pass_type in {"correction", "both"}:
        if not correction_data:
            print("No correction dataset items; skipping correction pass.", file=sys.stderr)
        else:
            payload["correction"] = run_correction(
                settings,
                store,
                providers,
                correction_data,
                explanation_lang=args.explanation_lang,
            )

    if args.pass_type in {"conversation", "both"}:
        if not conversation_data:
            print("No conversation dataset items; skipping conversation pass.", file=sys.stderr)
        else:
            payload["conversation"] = run_conversation(
                settings, store, providers, conversation_data
            )

    args.output.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Wrote {args.output}", file=sys.stderr)


if __name__ == "__main__":
    main()
