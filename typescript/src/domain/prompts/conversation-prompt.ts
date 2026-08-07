import {
  formatLearnerMemoryForPrompt,
  type LearnerMemory,
} from "../../domain/learner-memory.js";
import type { StorePort } from "../../store.js";
import { displayTopic, topicDescription } from "../../domain/topics.js";
import { pronounsInstruction } from "./shared.js";

export function conversationPrompt(
  template: string,
  input: {
    settings: Awaited<ReturnType<StorePort["getSettings"]>>;
    history: Array<{ role: string; content: string }>;
    userMessage: string;
    encouragementAllowed: boolean;
    learnerMemory: LearnerMemory;
    allowExplicitMemoryCallback: boolean;
    milestoneInstruction: string | null;
  },
): string {
  const topic = displayTopic(input.settings.topic, input.settings.sessionTopicText);
  const history = input.history.length
    ? input.history
        .map((item) => `${item.role === "assistant" ? "ASSISTANT" : "LEARNER"}: ${item.content}`)
        .join("\n")
    : "(no previous conversation)";
  const encouragementPolicy = input.milestoneInstruction
    ? `- Do NOT include separate encouragement or praise this turn; the Practice Milestone line is this turn's encouragement.`
    : input.encouragementAllowed
      ? `- You MAY include at most one short earned encouragement this turn if the learner showed real progress (fixed a prior pattern, used a natural expression, wrote a noticeably stronger reply, or returned after absence). Keep it to one short sentence and do not replace the continuation hook. Never use empty praise like "Great job!".`
      : `- Do NOT include encouragement or praise this turn.`;
  const milestonePolicy = input.milestoneInstruction
    ? `- ${input.milestoneInstruction}`
    : `- No Practice Milestone this turn.`;
  return template
    .replaceAll("{level}", input.settings.level)
    .replaceAll("{topic}", topic)
    .replaceAll(
      "{topic_description}",
      topicDescription(input.settings.topic, input.settings.sessionTopicText),
    )
    .replaceAll("{pronouns_instruction}", pronounsInstruction(input.settings.pronouns))
    .replaceAll("{history}", history)
    .replaceAll("{encouragement_policy}", encouragementPolicy)
    .replaceAll("{milestone_policy}", milestonePolicy)
    .replaceAll(
      "{learner_memory}",
      formatLearnerMemoryForPrompt(input.learnerMemory, {
        allowExplicitCallback: input.allowExplicitMemoryCallback,
      }),
    );
}

export function memoryExtractPrompt(
  template: string,
  input: {
    memory: LearnerMemory;
    history: Array<{ role: string; content: string }>;
    userMessage: string;
  },
): string {
  const history = input.history.length
    ? input.history
        .map((item) => `${item.role === "assistant" ? "ASSISTANT" : "LEARNER"}: ${item.content}`)
        .join("\n")
    : "(no previous conversation)";
  return template
    .replaceAll("{current_memory}", JSON.stringify(input.memory))
    .replaceAll("{history}", history);
}

export function openerPrompt(
  template: string,
  settings: Awaited<ReturnType<StorePort["getSettings"]>>,
  learnerMemory: LearnerMemory,
): string {
  const topic = displayTopic(settings.topic, settings.sessionTopicText);
  return template
    .replaceAll("{level}", settings.level)
    .replaceAll("{topic}", topic)
    .replaceAll("{topic_description}", topicDescription(settings.topic, settings.sessionTopicText))
    .replaceAll("{pronouns_instruction}", pronounsInstruction(settings.pronouns))
    .replaceAll(
      "{learner_memory}",
      formatLearnerMemoryForPrompt(learnerMemory, { allowExplicitCallback: false }),
    );
}
