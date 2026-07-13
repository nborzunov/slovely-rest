from __future__ import annotations

import re
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from chatty_rest.llm.base import LLMProvider


def parse_ground_truth_from_filename(filename: str) -> str:
    """Extract expected Slovenian text from audio filename.

    Example: 'pronunciation_sl_lepo_te_je_bilo_srečati.mp3'
             -> 'lepo te je bilo srečati'
    """
    # Remove extension
    name = filename.rsplit(".", 1)[0]

    # Remove prefix if present
    if name.startswith("pronunciation_sl_"):
        name = name[len("pronunciation_sl_") :]

    # Allow repeated takes to carry a stable suffix without affecting ground truth.
    name = re.sub(r"__rep\d+$", "", name)

    # Replace underscores with spaces
    text = name.replace("_", " ").strip()

    # Clean up spacing before common punctuation
    text = re.sub(r"\s+([.,!?;:])", r"\1", text)

    # Fix double periods
    text = text.replace("..", ".")

    return text.strip()


async def calculate_semantic_score(
    reference: str,
    hypothesis: str,
    llm_provider: LLMProvider,
) -> int:
    """Use an LLM provider to compare reference and hypothesis for semantic similarity (score from 0 to 100)."""
    ref_clean = reference.strip()
    hyp_clean = hypothesis.strip()

    if not ref_clean and not hyp_clean:
        return 100
    if not ref_clean or not hyp_clean:
        return 0

    from chatty_rest.llm.base import LLMMessage

    prompt = (
        "Compare the following two Slovenian sentences for semantic equivalence (meaning).\n"
        "Ignore minor punctuation, casing, spacing, or small spelling typos if they do not change the core meaning.\n"
        "Assign a score from 0 (completely different meaning) to 100 (exactly the same meaning).\n"
        "Return ONLY the score as a single integer, with no other text, explanation, or markdown formatting.\n\n"
        f"Reference (Ground Truth): \"{reference}\"\n"
        f"Hypothesis (Transcription): \"{hypothesis}\"\n\n"
        "Score:"
    )

    try:
        response = await llm_provider.complete(
            messages=[LLMMessage(role="user", content=prompt)],
            temperature=0.0,
            pass_type="evaluation",
        )
        content = response.content.strip()
        # Find the first integer in response
        digits = re.findall(r"\d+", content)
        if digits:
            score = int(digits[0])
            return max(0, min(100, score))
        return 0
    except Exception:
        # Default fallback if LLM call fails
        return 0
