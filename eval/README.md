# Evaluation datasets

Seed datasets and audio fixtures for correction, conversation, and speech quality checks. Items should be reviewed by a native Slovenian speaker before production tuning.

The former Python evaluation runners were removed after the TypeScript cutover. Automated service verification now uses Vitest plus the stack scripts:

- `slovely-stack/scripts/run-llm-full-cycle-test.sh` for real OpenRouter text and persistence
- `slovely-stack/scripts/run-audio-full-cycle-test.sh` for one known STT fixture and a TTS/STT round trip

The larger datasets and `stt_samples/` corpus remain available for model evaluation tooling and manual quality studies; routine tests intentionally do not run every sample.
