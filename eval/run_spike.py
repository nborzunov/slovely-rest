#!/usr/bin/env python3
"""Run correction/conversation prompt spike against the eval dataset."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from chatty_rest.config import Settings
from chatty_rest.llm.factory import create_provider
from chatty_rest.pipeline.conversation import ConversationPass
from chatty_rest.pipeline.correction import CorrectionPass


def load_dataset(path: Path) -> list[dict]:
    return json.loads(path.read_text(encoding="utf-8"))


def main() -> None:
    parser = argparse.ArgumentParser(description="Spike LLM prompts on eval dataset")
    parser.add_argument("--dataset", type=Path, default=Path(__file__).parent / "dataset.json")
    parser.add_argument("--limit", type=int, default=5)
    parser.add_argument("--pass-type", choices=["correction", "conversation", "both"], default="both")
    args = parser.parse_args()

    settings = Settings.from_env()
    provider = create_provider(settings)
    correction = CorrectionPass(provider, settings)
    conversation = ConversationPass(provider, settings)
    dataset = load_dataset(args.dataset)[: args.limit]

    results: list[dict] = []
    for item in dataset:
        entry = {"id": item["id"], "input": item["input"]}
        if args.pass_type in {"correction", "both"}:
            predicted = correction.run(
                user_message=item["input"],
                level=item["level"],
                corrections_mode="comprehensive",
                explanation_lang="en",
            )
            entry["predicted_correction"] = predicted.model_dump()
            entry["gold_corrected"] = item["corrected"]
            entry["gold_mistake_count"] = len(item["mistakes"])
        if args.pass_type in {"conversation", "both"}:
            reply = conversation.run(
                user_message=item["input"],
                level=item["level"],
                topic="everyday",
                pronouns="they",
                history=[],
            )
            entry["conversation_reply"] = reply
        results.append(entry)
        print(json.dumps(entry, ensure_ascii=False, indent=2))
        print("-" * 40)

    out = Path(__file__).parent / "spike_results.json"
    out.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Wrote {out}")


if __name__ == "__main__":
    main()
