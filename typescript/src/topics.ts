export const PRACTICE_TOPICS = [
  "everyday",
  "food",
  "shopping",
  "housing",
  "work",
  "health",
] as const;

export type PracticeTopic = (typeof PRACTICE_TOPICS)[number];

const TOPIC_DESCRIPTIONS: Record<string, string> = {
  everyday: "general everyday small talk and daily life",
  food: "food, cafes, ordering, preferences, paying, and cafe small talk",
  shopping: "shopping, prices, store help, pharmacy basics, and everyday errands",
  housing: "home, apartment, neighbors, repairs, moving, and utilities",
  work: "work, studies, schedules, colleagues, school, meetings, and tasks",
  health: "health, appointments, documents, bureaucracy, and official errands",
  official: "official errands, documents, and bureaucracy",
  social: "social life and meeting people",
  studies: "studies, school, and learning",
  hobbies: "hobbies and free time",
};

export function topicDescription(topic: string, sessionTopicText: string | null): string {
  if (sessionTopicText?.trim()) return `custom practice situation: ${sessionTopicText.trim()}`;
  return TOPIC_DESCRIPTIONS[topic] ?? topic;
}

export function displayTopic(topic: string, sessionTopicText: string | null): string {
  return sessionTopicText?.trim() || topic;
}

const UNSAFE_TOPIC_PATTERN =
  /\b(porn|sex|nude|naked|rape|kill|murder|suicide|self[-\s]?harm|bomb|terror|drug\s*deal|cocaine|heroin|how\s+to\s+(make|build)\s+(a\s+)?(bomb|weapon)|child\s*porn|underage\s*sex)\b/i;

export function validateCustomTopic(text: string): { ok: true; topic: string } | { ok: false; reason: "empty" | "unsafe" } {
  const topic = text.trim();
  if (!topic || topic.length < 2) return { ok: false, reason: "empty" };
  if (topic.length > 200) return { ok: false, reason: "empty" };
  if (UNSAFE_TOPIC_PATTERN.test(topic)) return { ok: false, reason: "unsafe" };
  return { ok: true, topic };
}
