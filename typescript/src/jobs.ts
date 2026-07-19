import type { StorePort } from "./store.js";

export async function runMaintenance(store: StorePort): Promise<void> {
  await store.query("DELETE FROM voice_reply_transcriptions WHERE expires_at < NOW()");
  await store.query("DELETE FROM integration_errors WHERE created_at < NOW() - INTERVAL '7 days'");
  await store.query(
    `DELETE FROM conversation_history WHERE created_at < NOW() -
     (SELECT (retention_days || ' days')::interval FROM retention_policies WHERE category='conversation_history' AND enabled LIMIT 1)`,
  );
}

export function scheduleMaintenance(store: StorePort): () => void {
  void runMaintenance(store);
  const timer = setInterval(() => void runMaintenance(store), 60 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
