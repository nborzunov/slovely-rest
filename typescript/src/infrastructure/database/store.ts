import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { UserStore } from "./user-store.js";
import { ChatStore } from "./chat-store.js";
import { PhraseStore } from "./phrase-store.js";
import { AnalyticsStore } from "./analytics-store.js";

export { parseLearnerMemory } from "./user-store.js";
export { type PracticeTurnDebug } from "./chat-store.js";
export { type HowToSayQueryDebug } from "./phrase-store.js";
export { parseCelebratedMilestones } from "../../practice-milestones.js";

export class Store {
  constructor(
    public readonly db: NodePgDatabase,
    public readonly pool: Pool,
    public readonly historyLimit = 20,
  ) {}
}

export interface Store extends UserStore, ChatStore, PhraseStore, AnalyticsStore {}

applyMixins(Store, [UserStore, ChatStore, PhraseStore, AnalyticsStore]);

function applyMixins(derivedCtor: any, constructors: any[]) {
  constructors.forEach((baseCtor) => {
    Object.getOwnPropertyNames(baseCtor.prototype).forEach((name) => {
      if (name !== 'constructor') {
        Object.defineProperty(
          derivedCtor.prototype,
          name,
          Object.getOwnPropertyDescriptor(baseCtor.prototype, name) || Object.create(null)
        );
      }
    });
  });
}

export type StorePort = {
  [K in keyof Store as Store[K] extends (...args: never[]) => unknown ? K : never]: Store[K];
};
