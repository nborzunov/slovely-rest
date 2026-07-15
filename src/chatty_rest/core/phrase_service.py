from datetime import datetime, timezone
import logging

from chatty_rest.config import Settings
from chatty_rest.core.store import Store
from chatty_rest.llm.factory import create_provider
from chatty_rest.pipeline.phrase_generator import PhraseGeneratorPass

from tenacity import retry, stop_after_attempt, wait_exponential

logger = logging.getLogger(__name__)

class PhraseService:
    def __init__(self, store: Store, settings: Settings) -> None:
        self._store = store
        self._settings = settings

    @retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10), reraise=True)
    def generate_and_broadcast_daily_phrase(self) -> dict | None:
        today_date = datetime.now(timezone.utc).date()
        now_ts = datetime.now(timezone.utc)
        
        # Check if already sent today
        if not self._settings.allow_multiple_phrases_per_day:
            existing = self._store.get_phrase_of_the_day(today_date)
            if existing:
                logger.info(f"Phrase already generated for {today_date}")
                return None
            
        history_rows = self._store.get_all_phrases_of_the_day()
        history_phrases = [row["phrase_text"] for row in history_rows]

        provider = create_provider(self._settings, self._store)
        generator = PhraseGeneratorPass(provider, self._settings)
        
        try:
            phrase_text, translation, examples = generator.run(history_phrases)
        except Exception as e:
            logger.error(f"Failed to generate phrase: {e}")
            raise
            
        # Store in DB
        record = self._store.insert_phrase_of_the_day(phrase_text, translation, examples, now_ts)
        
        # In a real system, we'd trigger the Telegram broadcast here.
        # Since Telegram bot logic is separate (chatty-telegram), maybe chatty-telegram 
        # polls or we send a webhook. But the spec says "chatty-telegram sends it".
        # We need to notify chatty-telegram. 
        # For now, let's just return the record.
        return record
