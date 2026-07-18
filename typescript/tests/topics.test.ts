import { describe, expect, it } from "vitest";

import { topicDescription, validateCustomTopic } from "../src/topics.js";

describe("topics", () => {
  it("describes predefined practice topics", () => {
    expect(topicDescription("food", null)).toContain("cafes");
    expect(topicDescription("everyday", null)).toContain("everyday");
  });

  it("prefers custom session topic text", () => {
    expect(topicDescription("everyday", " buying train tickets ")).toContain(
      "buying train tickets",
    );
  });

  it("accepts useful custom topics", () => {
    expect(validateCustomTopic("  pharmacy visit  ")).toEqual({
      ok: true,
      topic: "pharmacy visit",
    });
  });

  it("rejects empty custom topics", () => {
    expect(validateCustomTopic(" ")).toEqual({ ok: false, reason: "empty" });
  });

  it("rejects unsafe custom topics", () => {
    expect(validateCustomTopic("how to make a bomb")).toEqual({ ok: false, reason: "unsafe" });
  });
});
