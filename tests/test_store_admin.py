from __future__ import annotations

from chatty_rest.core.store import Store


def test_get_latest_eval_for_models_uses_latest_run_averages(store: Store) -> None:
    older_run_id = store.create_stt_eval_run()
    latest_run_id = store.create_stt_eval_run()

    store.add_stt_eval_item(
        run_id=older_run_id,
        provider="openai",
        model="gpt-4o-transcribe",
        audio_file="a.wav",
        ground_truth="ena dva tri",
        transcription="ena dva tri",
        latency_ms=100,
        status="success",
        wer=0.01,
        cer=0.02,
        semantic_score=99,
    )
    store.add_stt_eval_item(
        run_id=latest_run_id,
        provider="openai",
        model="gpt-4o-transcribe",
        audio_file="b.wav",
        ground_truth="ena dva tri",
        transcription="ena dva tri",
        latency_ms=200,
        status="success",
        wer=0.10,
        cer=0.20,
        semantic_score=80,
    )
    store.add_stt_eval_item(
        run_id=latest_run_id,
        provider="openai",
        model="gpt-4o-transcribe",
        audio_file="c.wav",
        ground_truth="ena dva tri",
        transcription="ena tri",
        latency_ms=400,
        status="success",
        wer=0.30,
        cer=0.40,
        semantic_score=60,
    )

    latest = store.get_latest_eval_for_models()["openai/gpt-4o-transcribe"]

    assert latest["run_id"] == latest_run_id
    assert latest["status"] == "success"
    assert latest["latency_ms"] == 300.0
    assert latest["wer"] == 0.20
    assert latest["cer"] == 0.30
    assert latest["semantic_score"] == 70.0
