import { LlmGatewayError } from "./openrouter.js";
import { SpeechProviderError } from "./speech.js";

const PRACTICE_UNAVAILABLE = "Practice is temporarily unavailable. Please try again.";
const PRACTICE_BUSY = "The tutor is busy right now. Please try again in a moment.";
const PRACTICE_TIMEOUT = "The tutor took too long to reply. Please try again.";
const VOICE_UNAVAILABLE = "Voice processing is temporarily unavailable. Please try again.";

/** Stable learner-facing detail for HTTP responses. Internal messages stay in logs only. */
export function clientFacingDetail(error: unknown, status: number): string {
  if (error instanceof LlmGatewayError) {
    if (error.kind === "rate_limit") return PRACTICE_BUSY;
    if (error.kind === "timeout") return PRACTICE_TIMEOUT;
    return PRACTICE_UNAVAILABLE;
  }
  if (error instanceof SpeechProviderError) return VOICE_UNAVAILABLE;
  if (status >= 500) return "Internal server error";
  return error instanceof Error ? error.message : "Request failed";
}
