import { describe, expect, it, vi } from "vitest";

import { loadConfig } from "../src/config.js";
import { MessageService } from "../src/message-service.js";
import type { Store } from "../src/store.js";

function baseSettings(overrides: Record<string, unknown> = {}) {
  return {
    level: "intermediate",
    topic: "everyday",
    sessionTopicText: null,
    pronouns: "they",
    replyMode: "text",
    voiceSpeed: "normal",
    explanationsInYourLanguage: true,
    explanationLang: "en",
    awaitingTopicChangeOpener: false,
    correctGuidanceShown: false,
    repeatTipGuidanceShown: false,
    practiceTurnCount: 0,
    lastEncouragementTurn: 0,
    learnerMemory: {
      interests: [],
      goals: [],
      situations: [],
      personalFacts: [],
      openThreads: [],
    },
    celebratedMilestones: [],
    ...overrides,
  };
}

function testConfig() {
  return loadConfig({
    DATABASE_URL: "postgresql://localhost/slovely",
    REST_API_TOKEN: "token",
    JWT_SECRET: "0123456789abcdef",
    OPENROUTER_API_KEY: "openrouter-token",
    OPENROUTER_MAX_RETRIES: "1",
  });
}

function llmJson(payload: unknown) {
  return Response.json({
    model: "google/gemini-2.5-flash",
    choices: [{ message: { content: JSON.stringify(payload) } }],
  });
}

function llmText(text: string) {
  return Response.json({
    model: "google/gemini-2.5-flash",
    choices: [{ message: { content: text } }],
  });
}

function emptyMemoryUpdate() {
  return llmJson({
    interests: [],
    goals: [],
    situations: [],
    personal_facts: [],
    remove_personal_facts: [],
    open_threads: [],
  });
}

function createStore(initial = baseSettings()) {
  const state = {
    settings: { ...initial },
    patterns: new Map<string, { occurrenceCount: number; firstExplanation: string | null }>(),
  };
  const store = {
    getSettings: vi.fn(async () => ({ ...state.settings })),
    getHistory: vi.fn().mockResolvedValue([]),
    appendHistory: vi.fn().mockResolvedValue(undefined),
    recordChatTurn: vi.fn().mockResolvedValue(1),
    patchSettings: vi.fn(async (_userId: number, patch: Record<string, unknown>) => {
      state.settings = { ...state.settings, ...patch };
      return { ...state.settings };
    }),
    resetCorrectionGuidance: vi.fn(async () => {
      state.settings = {
        ...state.settings,
        correctGuidanceShown: false,
        repeatTipGuidanceShown: false,
      };
      return { ...state.settings };
    }),
    onPracticeTurnCompleted: vi.fn().mockResolvedValue(undefined),
    resetConversation: vi.fn(async () => {
      const memory = state.settings.learnerMemory as {
        interests: string[];
        goals: string[];
        situations: string[];
        personalFacts: string[];
        openThreads: unknown[];
      };
      state.settings = {
        ...state.settings,
        topic: "everyday",
        sessionTopicText: null,
        awaitingTopicChangeOpener: true,
        learnerMemory: { ...memory, openThreads: [] },
      };
      return { ...state.settings };
    }),
    getPatternOccurrence: vi.fn(async (userId: number, patternKey: string, kind: string) => {
      return state.patterns.get(`${userId}:${kind}:${patternKey}`) ?? null;
    }),
    recordPatternOccurrence: vi.fn(
      async (input: {
        userId: number;
        patternKey: string;
        kind: string;
        explanation: string;
      }) => {
        const key = `${input.userId}:${input.kind}:${input.patternKey}`;
        const existing = state.patterns.get(key);
        if (!existing) {
          const created = {
            occurrenceCount: 1,
            firstExplanation: input.explanation || null,
          };
          state.patterns.set(key, created);
          return created;
        }
        const updated = {
          occurrenceCount: existing.occurrenceCount + 1,
          firstExplanation: existing.firstExplanation ?? (input.explanation || null),
        };
        state.patterns.set(key, updated);
        return updated;
      },
    ),
  };
  return { store: store as unknown as Store, state };
}

describe("MessageService", () => {
  it("delivers conversation when the correction provider fails", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("correction unavailable", { status: 503 }))
      .mockResolvedValueOnce(llmText("Danes je res lepo. Kako pa si ti?"))
      .mockResolvedValueOnce(new Response("correction unavailable", { status: 503 }))
      .mockResolvedValueOnce(emptyMemoryUpdate())
      ;
    const { store } = createStore();
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    const response = await service.practice(99, "Danes je lepo.", "comprehensive");

    expect(response.reply).toBe("Danes je res lepo. Kako pa si ti?");
    expect(response.correction).toBeNull();
    expect(response.correction_display).toBe("unavailable");
    expect(response.integration_errors).toEqual([
      expect.objectContaining({ step: "correction", error: "OpenRouter returned 503" }),
    ]);
    const correctionBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof correctionBody !== "string") throw new Error("Expected correction request body");
    const request = JSON.parse(correctionBody) as {
      messages: Array<{ role: string; content: string }>;
    };
    const prompt = request.messages[0]?.content ?? "";
    expect(prompt).toContain("fluency tip");
    expect(prompt).toContain("Correction Pattern");
    const conversationBody = fetchMock.mock.calls[1]?.[1]?.body;
    if (typeof conversationBody !== "string") throw new Error("Expected conversation request body");
    const conversationRequest = JSON.parse(conversationBody) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(conversationRequest.messages[0]?.content).toContain("one concrete continuation hook");
    expect(conversationRequest.messages[0]?.content).not.toMatch(/\{(?:topic|history|level|encouragement_policy)\}/);
  });

  it("shows first-time correct guidance once, then suppresses correct text cards", async () => {
    const correctPayload = {
      original: "Danes je lepo.",
      corrected: "Danes je lepo.",
      mistakes: [],
      fluency_tip: null,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(llmJson(correctPayload))
      .mockResolvedValueOnce(llmText("Res je. Kam greš?"))
      .mockResolvedValueOnce(emptyMemoryUpdate())
      .mockResolvedValueOnce(llmJson(correctPayload))
      .mockResolvedValueOnce(llmText("Super. Kaj pa potem?"))
      .mockResolvedValueOnce(emptyMemoryUpdate())
      ;
    const { store, state } = createStore();
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    const first = await service.practice(7, "Danes je lepo.", "comprehensive");
    expect(first.correction_display).toBe("card");
    expect(first.correction).toEqual(
      expect.objectContaining({ mistakes: [], fluency_tip: null, show_repeat_tip: false }),
    );
    expect(state.settings.correctGuidanceShown).toBe(true);

    const second = await service.practice(7, "Danes je lepo.", "comprehensive");
    expect(second.correction_display).toBe("none");
    expect(second.correction).toBeNull();
  });

  it("keeps voice transcription after correct guidance without a well-done card", async () => {
    const correctPayload = {
      original: "Danes je lepo.",
      corrected: "Danes je lepo.",
      mistakes: [],
      fluency_tip: null,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(llmJson(correctPayload))
      .mockResolvedValueOnce(llmText("Res je. Kam greš?"))
      .mockResolvedValueOnce(emptyMemoryUpdate());
    const { store } = createStore(baseSettings({ correctGuidanceShown: true }));
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    const response = await service.practice(7, "Danes je lepo.", "comprehensive", "voice");

    expect(response.correction_display).toBe("transcription");
    expect(response.correction).toBeNull();
  });

  it("spaces Correction Pattern explanations on 1, 3, 6 and shortens later reminders", async () => {
    const mistake = {
      span: "trgovina",
      fix: "trgovini",
      type: "case",
      explanation:
        "After v expressing location, use the locative form. This is a common pattern with place names and shops.",
      severity: "critical" as const,
      pattern: "case.locative_after_v_location",
    };
    const payload = {
      original: "Grem v trgovina.",
      corrected: "Grem v trgovini.",
      mistakes: [mistake],
      fluency_tip: null,
    };
    const fetchMock = vi.fn<typeof fetch>();
    for (let i = 0; i < 3; i += 1) {
      fetchMock.mockResolvedValueOnce(llmJson(payload));
      fetchMock.mockResolvedValueOnce(llmText("Aha. Kaj boš kupil?"));
      fetchMock.mockResolvedValueOnce(emptyMemoryUpdate());
    }
    const { store, state } = createStore();
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    const first = await service.practice(7, "Grem v trgovina.", "comprehensive");
    expect(first.correction?.mistakes[0]?.explanation).toContain("After v expressing location");
    expect(first.correction?.show_repeat_tip).toBe(true);
    expect(state.settings.repeatTipGuidanceShown).toBe(true);

    const second = await service.practice(7, "Grem v trgovina.", "comprehensive");
    expect(second.correction?.mistakes[0]?.explanation).toBe("");
    expect(second.correction?.mistakes[0]?.fix).toBe("trgovini");
    expect(second.correction?.show_repeat_tip).toBe(false);

    const third = await service.practice(7, "Grem v trgovina.", "comprehensive");
    expect(third.correction?.mistakes[0]?.explanation).toBe(
      "After v expressing location, use the locative form.",
    );
    expect(third.correction?.mistakes[0]?.pattern).toBe("case.locative_after_v_location");
  });

  it("preserves Correction Pattern history across Conversation Reset", async () => {
    const mistake = {
      span: "trgovina",
      fix: "trgovini",
      type: "case",
      explanation: "Use locative after v.",
      severity: "critical" as const,
      pattern: "case.locative_after_v_location",
    };
    const payload = {
      original: "Grem v trgovina.",
      corrected: "Grem v trgovini.",
      mistakes: [mistake],
      fluency_tip: null,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(llmJson(payload))
      .mockResolvedValueOnce(llmText("Kaj boš kupil?"))
      .mockResolvedValueOnce(emptyMemoryUpdate())
      .mockResolvedValueOnce(llmJson(payload))
      .mockResolvedValueOnce(llmText("In potem?"))
      .mockResolvedValueOnce(emptyMemoryUpdate())
      ;
    const { store, state } = createStore();
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    await service.practice(7, "Grem v trgovina.", "comprehensive");
    await store.resetConversation(7);
    expect(state.patterns.size).toBe(1);

    const afterReset = await service.practice(7, "Grem v trgovina.", "comprehensive");
    expect(afterReset.correction?.mistakes[0]?.explanation).toBe("");
    expect(state.patterns.get("7:mistake:case.locative_after_v_location")?.occurrenceCount).toBe(2);
  });

  it("re-enables guidance after Day 30 return via onPracticeTurnCompleted", async () => {
    const correctPayload = {
      original: "Danes je lepo.",
      corrected: "Danes je lepo.",
      mistakes: [],
      fluency_tip: null,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(llmJson(correctPayload))
      .mockResolvedValueOnce(llmText("Kam greš?"))
      .mockResolvedValueOnce(emptyMemoryUpdate())
      .mockResolvedValueOnce(llmJson(correctPayload))
      .mockResolvedValueOnce(llmText("In potem?"))
      .mockResolvedValueOnce(emptyMemoryUpdate());
    const { store, state } = createStore(
      baseSettings({ correctGuidanceShown: true, repeatTipGuidanceShown: true }),
    );
    store.onPracticeTurnCompleted = vi.fn(async () => {
      await store.resetCorrectionGuidance(7);
    });
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    const first = await service.practice(7, "Danes je lepo.", "comprehensive");
    expect(first.correction_display).toBe("none");
    expect(store.onPracticeTurnCompleted).toHaveBeenCalled();
    expect(state.settings.correctGuidanceShown).toBe(false);

    const second = await service.practice(7, "Danes je lepo.", "comprehensive");
    expect(second.correction_display).toBe("card");
    expect(second.correction).not.toBeNull();
  });

  it("spaces fluency pattern explanations on 1, 3, 6, 10 with shorter later reminders", async () => {
    const tip = {
      span: "Naredim kavo",
      suggestion: "Skuham kavo",
      explanation:
        "For coffee, Slovenian usually uses 'skuhati'. Native speakers rarely say narediti kavo.",
      pattern: "skuhati kavo",
    };
    const payload = {
      original: "Naredim kavo.",
      corrected: "Skuham kavo.",
      mistakes: [],
      fluency_tip: tip,
    };
    const fetchMock = vi.fn<typeof fetch>();
    for (let i = 0; i < 10; i += 1) {
      fetchMock.mockResolvedValueOnce(llmJson(payload));
      fetchMock.mockResolvedValueOnce(llmText("Kakšno kavo imaš najraje?"));
      fetchMock.mockResolvedValueOnce(emptyMemoryUpdate());
    }
    const { store } = createStore(baseSettings({ repeatTipGuidanceShown: true }));
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    const explanations: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const response = await service.practice(7, "Naredim kavo.", "comprehensive");
      explanations.push(response.correction?.fluency_tip?.explanation ?? "");
    }

    expect(explanations[0]).toContain("For coffee, Slovenian usually uses 'skuhati'");
    expect(explanations[1]).toBe("");
    expect(explanations[2]).toBe("For coffee, Slovenian usually uses 'skuhati'.");
    expect(explanations[3]).toBe("");
    expect(explanations[4]).toBe("");
    expect(explanations[5]).toBe("For coffee, Slovenian usually uses 'skuhati'.");
    expect(explanations[6]).toBe("");
    expect(explanations[7]).toBe("");
    expect(explanations[8]).toBe("");
    expect(explanations[9]).toBe("For coffee, Slovenian usually uses 'skuhati'.");
  });

  it("explains Correction Patterns again on the 10th spaced occurrence", async () => {
    const mistake = {
      span: "trgovina",
      fix: "trgovini",
      type: "case",
      explanation:
        "After v expressing location, use the locative form. This is a common pattern with place names and shops.",
      severity: "critical" as const,
      pattern: "case.locative_after_v_location",
    };
    const payload = {
      original: "Grem v trgovina.",
      corrected: "Grem v trgovini.",
      mistakes: [mistake],
      fluency_tip: null,
    };
    const fetchMock = vi.fn<typeof fetch>();
    for (let i = 0; i < 10; i += 1) {
      fetchMock.mockResolvedValueOnce(llmJson(payload));
      fetchMock.mockResolvedValueOnce(llmText("Kaj boš kupil?"));
      fetchMock.mockResolvedValueOnce(emptyMemoryUpdate());
    }
    const { store } = createStore(baseSettings({ repeatTipGuidanceShown: true }));
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    const explanations: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const response = await service.practice(7, "Grem v trgovina.", "comprehensive");
      explanations.push(response.correction?.mistakes?.[0]?.explanation ?? "");
    }

    expect(explanations[0]).toContain("After v expressing location");
    expect(explanations[2]).toBe("After v expressing location, use the locative form.");
    expect(explanations[5]).toBe("After v expressing location, use the locative form.");
    expect(explanations[9]).toBe("After v expressing location, use the locative form.");
    expect(explanations.filter((value) => value === "").length).toBe(6);
  });

  it("accepts and persists a fluency tip with the correction payload", async () => {
    const correctionPayload = {
      original: "Naredim kavo.",
      corrected: "Skuham kavo.",
      mistakes: [],
      fluency_tip: {
        span: "Naredim kavo",
        suggestion: "Skuham kavo",
        explanation: "For coffee, Slovenian usually uses 'skuhati'.",
        pattern: "skuhati kavo",
      },
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(llmJson(correctionPayload))
      .mockResolvedValueOnce(llmText("Super. Kakšno kavo imaš najraje?"))
      .mockResolvedValueOnce(emptyMemoryUpdate())
      ;
    const { store } = createStore();
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    const response = await service.practice(7, "Naredim kavo.", "comprehensive");

    expect(response.correction).toEqual(
      expect.objectContaining({
        ...correctionPayload,
        fluency_tip: expect.objectContaining({
          pattern: "skuhati kavo",
          explanation: "For coffee, Slovenian usually uses 'skuhati'.",
        }),
        show_repeat_tip: true,
      }),
    );
  });

  it("accepts a correction response without a fluency tip", async () => {
    const correctionPayload = {
      original: "Jaz gre domov.",
      corrected: "Jaz grem domov.",
      mistakes: [
        {
          span: "gre",
          fix: "grem",
          type: "verb_form",
          explanation: "First person singular is grem.",
          severity: "critical",
          pattern: "verb_form.first_person_singular_iti",
        },
      ],
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(llmJson(correctionPayload))
      .mockResolvedValueOnce(llmText("Aha. Kam greš?"))
      .mockResolvedValueOnce(emptyMemoryUpdate())
      ;
    const { store } = createStore();
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    const response = await service.practice(7, "Jaz gre domov.", "comprehensive");

    expect(response.correction).toEqual(
      expect.objectContaining({
        mistakes: [
          expect.objectContaining({
            span: "gre",
            fix: "grem",
            pattern: "verb_form.first_person_singular_iti",
          }),
        ],
        fluency_tip: null,
        show_repeat_tip: true,
      }),
    );
  });

  it("clears awaiting topic selection and defaults to everyday when practice starts without a pick", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        llmJson({
          original: "Živjo",
          corrected: "Živjo",
          mistakes: [],
          fluency_tip: null,
        }),
      )
      .mockResolvedValueOnce(llmText("Živjo! Kako si?"))
      .mockResolvedValueOnce(emptyMemoryUpdate())
      ;
    const { store } = createStore(baseSettings({ awaitingTopicChangeOpener: true }));
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    await service.practice(3, "Živjo", "comprehensive");

    expect(store.patchSettings).toHaveBeenCalledWith(
      3,
      expect.objectContaining({
        awaitingTopicChangeOpener: false,
        topic: "everyday",
      }),
    );
  });

  it("builds a topic-aware opener prompt", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(llmText("Živjo! Kaj bi danes naročil?"));
    const { store } = createStore(
      baseSettings({
        topic: "food",
        learnerMemory: {
          interests: ["cafes"],
          goals: [],
          situations: [],
          personalFacts: [],
          openThreads: [],
        },
      }),
    );
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    const response = await service.opener(11);

    expect(response.reply).toBe("Živjo! Kaj bi danes naročil?");
    expect(response.correction_display).toBe("none");
    const body = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof body !== "string") throw new Error("Expected opener request body");
    const request = JSON.parse(body) as { messages: Array<{ role: string; content: string }> };
    const prompt = request.messages[0]?.content ?? "";
    expect(prompt).toContain("food, cafes");
    expect(prompt).toContain("Topic: food");
    expect(prompt).toContain("cafes");
    expect(prompt).toMatch(/silently/i);
    expect(prompt).not.toMatch(/\{learner_memory\}/);
  });

  it("gates earned encouragement with a cooldown in the conversation prompt", async () => {
    const correctPayload = {
      original: "Danes je lepo.",
      corrected: "Danes je lepo.",
      mistakes: [],
      fluency_tip: null,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(llmJson(correctPayload))
      .mockResolvedValueOnce(llmText("Kam greš?"))
      .mockResolvedValueOnce(emptyMemoryUpdate())
      .mockResolvedValueOnce(llmJson(correctPayload))
      .mockResolvedValueOnce(llmText("In potem?"))
      .mockResolvedValueOnce(emptyMemoryUpdate())
      ;
    const { store } = createStore();
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    await service.practice(7, "Danes je lepo.", "comprehensive");
    const firstBody = fetchMock.mock.calls[1]?.[1]?.body;
    if (typeof firstBody !== "string") throw new Error("Expected conversation body");
    expect(JSON.parse(firstBody).messages[0].content).toContain("MAY include at most one short earned encouragement");

    await service.practice(7, "Danes je lepo.", "comprehensive");
    const secondBody = fetchMock.mock.calls[4]?.[1]?.body;
    if (typeof secondBody !== "string") throw new Error("Expected conversation body");
    expect(JSON.parse(secondBody).messages[0].content).toContain("Do NOT include encouragement");
  });

  it("increments Practice Turn count and celebrates a milestone once with spelled-out ordinal", async () => {
    const correctPayload = {
      original: "Danes je lepo.",
      corrected: "Danes je lepo.",
      mistakes: [],
      fluency_tip: null,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(llmJson(correctPayload))
      .mockResolvedValueOnce(llmText("Mimogrede — to je že tvoj petdeseti pogovorni odgovor. Kam greš?"))
      .mockResolvedValueOnce(emptyMemoryUpdate())
      ;
    const { store, state } = createStore(
      baseSettings({
        practiceTurnCount: 49,
        lastEncouragementTurn: 40,
        celebratedMilestones: [],
      }),
    );
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    await service.practice(7, "Danes je lepo.", "comprehensive");

    expect(state.settings.practiceTurnCount).toBe(50);
    expect(state.settings.celebratedMilestones).toEqual([50]);
    expect(state.settings.lastEncouragementTurn).toBe(50);
    const conversationBody = fetchMock.mock.calls[1]?.[1]?.body;
    if (typeof conversationBody !== "string") throw new Error("Expected conversation body");
    const prompt = JSON.parse(conversationBody).messages[0].content as string;
    expect(prompt).toContain("petdeseti");
    expect(prompt).not.toMatch(/\b50\b/);
    expect(prompt).toMatch(/milestone line is this turn's encouragement/i);
  });

  it("injects Learner Memory silently and persists explicit-fact updates", async () => {
    const correctPayload = {
      original: "Rad hodim v hribe.",
      corrected: "Rad hodim v hribe.",
      mistakes: [],
      fluency_tip: null,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(llmJson(correctPayload))
      .mockResolvedValueOnce(llmText("Lepo! Katero pot imaš najraje?"))
      .mockResolvedValueOnce(
        llmJson({
          interests: ["hiking"],
          goals: [],
          situations: [],
          personal_facts: ["likes hiking in the hills"],
          remove_personal_facts: [],
          open_threads: [{ summary: "favorite hiking routes" }],
        }),
      );
    const { store, state } = createStore(
      baseSettings({
        learnerMemory: {
          interests: [],
          goals: ["workplace Slovenian"],
          situations: [],
          personalFacts: [],
          openThreads: [],
        },
      }),
    );
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    await service.practice(7, "Rad hodim v hribe.", "comprehensive");

    const conversationBody = fetchMock.mock.calls[1]?.[1]?.body;
    if (typeof conversationBody !== "string") throw new Error("Expected conversation body");
    const prompt = JSON.parse(conversationBody).messages[0].content as string;
    expect(prompt).toContain("workplace Slovenian");
    expect(prompt).toMatch(/silently/i);
    expect(prompt).toMatch(/Do not explicitly recall/i);
    expect(state.settings.learnerMemory).toEqual(
      expect.objectContaining({
        interests: ["hiking"],
        goals: ["workplace Slovenian"],
        personalFacts: ["likes hiking in the hills"],
        openThreads: [expect.objectContaining({ summary: "favorite hiking routes" })],
      }),
    );
  });

  it("keeps Learner Memory on Conversation Reset while clearing open threads", async () => {
    const { store, state } = createStore(
      baseSettings({
        learnerMemory: {
          interests: ["travel"],
          goals: ["B1 speaking"],
          situations: [],
          personalFacts: ["lives in Maribor"],
          openThreads: [{ summary: "visa paperwork", updatedAt: "2026-07-10T10:00:00.000Z" }],
        },
      }),
    );

    await store.resetConversation(7);

    expect(state.settings.learnerMemory).toEqual({
      interests: ["travel"],
      goals: ["B1 speaking"],
      situations: [],
      personalFacts: ["lives in Maribor"],
      openThreads: [],
    });
  });

  it("does not increment Practice Turn count for opener (non-practice)", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(llmText("Živjo! Kaj bi danes naročil?"));
    const { store, state } = createStore(baseSettings({ practiceTurnCount: 12, topic: "food" }));
    const service = await MessageService.create(testConfig(), store, "prompts", fetchMock);

    await service.opener(11);

    expect(state.settings.practiceTurnCount).toBe(12);
    expect(store.patchSettings).not.toHaveBeenCalledWith(
      11,
      expect.objectContaining({ practiceTurnCount: expect.anything() }),
    );
  });
});
