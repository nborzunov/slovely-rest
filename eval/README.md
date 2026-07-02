# Eval dataset

Seed datasets for correction and conversation prompt quality. Items should be reviewed by a native Slovenian speaker before production tuning.

## Files

- `schema.json` — JSON schema for correction eval items
- `dataset.json` — 50+ learner sentences (expat + student buckets)
- `conversation_schema.json` — schema for conversation eval items
- `conversation_dataset.json` — conversation eval set (seeded with starter cases)
- `run_spike.py` — spike correction/conversation prompts against a single configured provider
- `compare_llm.py` — compare `gemini` vs `openai` on correction and/or conversation datasets
- `compare_stt.py` — compare OpenAI STT models on sample audio

## Run spike (single provider)

Uses `LLM_PROVIDER` from your environment.

```bash
export OPENAI_API_KEY=...
export GEMINI_API_KEY=...   # when LLM_PROVIDER=gemini
pip install -e ".[dev]"
python eval/run_spike.py --limit 10 --pass-type both
```

Results are written to `eval/spike_results.json` for native speaker review.

## Compare LLM providers

Prepare or extend datasets, then run both providers and write `eval/llm_compare_results.json`:

```bash
export OPENAI_API_KEY=...
export GEMINI_API_KEY=...
export DATABASE_URL=postgresql://chatty:chatty@localhost:5432/chatty
pip install -e ".[dev]"
python eval/compare_llm.py --providers gemini,openai --pass-type both --limit 10
```

- **Correction items** come from `eval/dataset.json` (existing).
- **Conversation items** go in `eval/conversation_dataset.json` (see `conversation_schema.json`).

Flip production provider with `LLM_PROVIDER=openai` or `LLM_PROVIDER=gemini`. LLM logs record the model name per request.

## Compare STT providers

Place sample voice clips in `eval/stt_samples/` (or pass paths on the command line), then:

```bash
export OPENAI_API_KEY=...
export DATABASE_URL=postgresql://chatty:chatty@localhost:5432/chatty
pip install -e ".[dev,stt-local]"   # stt-local for Slovenian Whisper
python eval/compare_stt.py --providers local,openai --models gpt-4o-transcribe,whisper-1 path/to/sample.ogg
```

Optional contextual prompt (simulates previous Chatty reply):

```bash
python eval/compare_stt.py --providers openai --context "Kako si danes?" sample.ogg
```

Flip `STT_PROVIDER` (`local` or `openai`) and `STT_MODEL` in `.env` for production; STT logs record the model name per request. Voice messages longer than 60 seconds are rejected in the bot.
