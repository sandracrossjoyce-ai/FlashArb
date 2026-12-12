import { logger } from '../logger';

/** Minimal Telegram notifier: no SDK, no database, no inbound commands. */
export class Notifier {
  private lastSentAt = 0;

  constructor(private readonly config?: { token: string; chatId: string }) {}

  get enabled(): boolean {
    return this.config !== undefined;
  }

  async send(text: string): Promise<void> {
    if (!this.config) return;

    const now = Date.now();
    if (now - this.lastSentAt < 1_000) return;
    this.lastSentAt = now;

    try {
      const response = await fetch(
        `https://api.telegram.org/bot${this.config.token}/sendMessage`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            chat_id: this.config.chatId,
            text: text.slice(0, 3_800),
            disable_web_page_preview: true,
          }),
          signal: AbortSignal.timeout(10_000),
        },
      );

      if (!response.ok) {
        logger.warn({ status: response.status }, 'Telegram notification failed');
      }
    } catch (error) {
      logger.warn({ error: error instanceof Error ? error.message : String(error) }, 'Telegram error');
    }
  }
}
