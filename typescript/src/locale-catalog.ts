import { readFileSync, readdirSync } from "node:fs";
import { extname, join, parse } from "node:path";

export type LocaleMessages = Record<string, string>;

export class LocaleCatalog {
  private readonly locales = new Map<string, LocaleMessages>();

  constructor(directory: string) {
    for (const filename of readdirSync(directory)) {
      if (extname(filename) !== ".json") continue;
      const value: unknown = JSON.parse(readFileSync(join(directory, filename), "utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      this.locales.set(parse(filename).name, value as LocaleMessages);
    }
  }

  t(language: string, key: string): string {
    const fallback = this.locales.get("en") ?? {};
    return this.locales.get(language)?.[key] ?? fallback[key] ?? key;
  }
}
