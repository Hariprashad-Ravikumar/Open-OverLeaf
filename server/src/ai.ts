import { aiAddress, askModel, isTask, type AiInput, type AiTask } from '../../shared/ai.js';
import type { Config } from './config.js';
import { getSetting, setSetting, type DB } from './db.js';
import type { SecretBox } from './security.js';
import { HttpError } from './service.js';

/** Optional help from a chat model. Off until an admin sets an address and a model. What it is asked is in `shared/ai.ts`. */
export type { AiTask };

export class Assistant {
  private active = new Map<string, number>();

  constructor(
    private config: Config,
    private db: DB,
    private secrets: SecretBox,
  ) {}

  settings() {
    const url = getSetting(this.db, 'ai_url') ?? this.config.aiUrl;
    const model = getSetting(this.db, 'ai_model') ?? this.config.aiModel;
    const sealed = getSetting(this.db, 'ai_key');
    let key = this.config.aiKey;
    if (sealed) {
      try {
        key = this.secrets.open(sealed);
      } catch {
        key = '';
      }
    }
    return { url, model, key };
  }

  publicSettings() {
    const { url, model, key } = this.settings();
    return { url, model, hasKey: !!key, enabled: !!(url && model) };
  }

  save(body: { url?: unknown; model?: unknown; key?: unknown }) {
    if (body.url !== undefined) setSetting(this.db, 'ai_url', aiAddress(body.url));
    if (body.model !== undefined) setSetting(this.db, 'ai_model', String(body.model).trim());
    if (body.key !== undefined) setSetting(this.db, 'ai_key', body.key ? this.secrets.seal(String(body.key).trim()) : '');
    return this.publicSettings();
  }

  async ask(userId: string, task: AiTask, input: AiInput): Promise<{ text: string }> {
    const settings = this.settings();
    if (!settings.url || !settings.model) throw new HttpError(400, 'Writing help is off. An admin can set a model under Account.');
    if (!isTask(task)) throw new HttpError(400, 'Unknown request');
    if ((this.active.get(userId) ?? 0) >= 2) throw new HttpError(429, 'Two requests are already running. Wait for one to finish.');
    this.active.set(userId, (this.active.get(userId) ?? 0) + 1);
    try {
      return { text: await askModel(settings, task, input) };
    } finally {
      this.active.set(userId, (this.active.get(userId) ?? 1) - 1);
    }
  }
}
