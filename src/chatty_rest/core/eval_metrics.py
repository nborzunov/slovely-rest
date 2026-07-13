from __future__ import annotations

import re


def clean_text(text: str) -> str:
    """Lowercase text and remove basic punctuation."""
    text = text.lower().strip()
    # Replace underscores with spaces
    text = text.replace("_", " ")
    # Remove standard punctuation characters
    text = re.sub(r"[.,!?;:\"'()\[\]\-—]", "", text)
    # Normalize whitespace
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def levenshtein_distance(seq1: list[str] | str, seq2: list[str] | str) -> int:
    """Compute Levenshtein distance between two sequences."""
    n, m = len(seq1), len(seq2)
    if n > m:
        seq1, seq2 = seq2, seq1
        n, m = m, n

    current_row = list(range(n + 1))
    for i in range(1, m + 1):
        previous_row = current_row
        current_row = [i] + [0] * n
        for j in range(1, n + 1):
            add = previous_row[j] + 1
            delete = current_row[j - 1] + 1
            change = previous_row[j - 1]
            if seq1[j - 1] != seq2[i - 1]:
                change += 1
            current_row[j] = min(add, delete, change)

    return current_row[n]


def calculate_wer(reference: str, hypothesis: str) -> float:
    """Calculate Word Error Rate (WER) between reference and hypothesis."""
    ref_words = clean_text(reference).split()
    hyp_words = clean_text(hypothesis).split()

    if not ref_words:
        return 0.0 if not hyp_words else 1.0

    dist = levenshtein_distance(ref_words, hyp_words)
    return float(dist) / len(ref_words)


def calculate_cer(reference: str, hypothesis: str) -> float:
    """Calculate Character Error Rate (CER) between reference and hypothesis."""
    ref_chars = clean_text(reference)
    hyp_chars = clean_text(hypothesis)

    if not ref_chars:
        return 0.0 if not hyp_chars else 1.0

    dist = levenshtein_distance(ref_chars, hyp_chars)
    return float(dist) / len(ref_chars)
