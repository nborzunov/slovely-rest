from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock
import pytest

from chatty_rest.core.eval_metrics import calculate_wer, calculate_cer, clean_text
from chatty_rest.core.eval_helpers import parse_ground_truth_from_filename, calculate_semantic_score


def test_clean_text() -> None:
    assert clean_text("Dober dan, kako ste?") == "dober dan kako ste"
    assert clean_text("najraje_imam_v_solati_paradižnik..") == "najraje imam v solati paradižnik"


def test_calculate_wer() -> None:
    # Exact match
    assert calculate_wer("dostop do vrtcev za vse otroke", "dostop do vrtcev za vse otroke") == 0.0
    # One deletion
    assert calculate_wer("dostop do vrtcev za vse otroke", "dostop do vrtcev za vse") == 1.0 / 6.0
    # One substitution
    assert calculate_wer("dostop do vrtcev za vse otroke", "dostop do šol za vse otroke") == 1.0 / 6.0
    # Empty inputs
    assert calculate_wer("", "") == 0.0
    assert calculate_wer("test", "") == 1.0
    assert calculate_wer("", "test") == 1.0


def test_calculate_cer() -> None:
    assert calculate_cer("voda", "voda") == 0.0
    assert calculate_cer("voda", "vode") == 0.25
    assert calculate_cer("", "") == 0.0


def test_parse_ground_truth_from_filename() -> None:
    assert parse_ground_truth_from_filename("pronunciation_sl_lepo_te_je_bilo_srečati.mp3") == "lepo te je bilo srečati"
    assert parse_ground_truth_from_filename("pronunciation_sl_na_pomlad_se_je_zgodil_vzbrst..mp3") == "na pomlad se je zgodil vzbrst."
    assert parse_ground_truth_from_filename("najraje_imam_v_solati_paradižnik..mp3") == "najraje imam v solati paradižnik."


@pytest.mark.asyncio
async def test_calculate_semantic_score() -> None:
    llm = MagicMock()
    # Mock LLM return content
    llm.complete = AsyncMock(return_value=MagicMock(content="95"))
    score = await calculate_semantic_score("kako vam je ime?", "kako vam je ime", llm)
    assert score == 95
    llm.complete.assert_called_once()
