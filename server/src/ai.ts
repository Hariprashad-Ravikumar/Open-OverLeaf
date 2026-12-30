import type { Config } from './config.js';
import { getSetting, setSetting, type DB } from './db.js';
import type { SecretBox } from './security.js';
import { HttpError } from './service.js';

/**
 * Optional writing help from any server that speaks the OpenAI chat format: Ollama, llama.cpp or
 * LM Studio on your own machine, or a hosted service with your own key. Off until an admin sets it.
 */
export type AiTask = 'fix' | 'rewrite' | 'write';

const SYSTEM: Record<AiTask, string> = {
  fix: 'You help people fix LaTeX errors. You get one error and the source lines around it. Answer in two parts. First, one or two short sentences saying what is wrong. Then, if a change to the given lines fixes it, a fenced ```latex block holding ALL the given lines after the fix, with nothing added or left out and no line numbers. If the fix belongs elsewhere, say where and leave out the block.',
  rewrite:
    'You edit passages from LaTeX papers. Follow the instruction and change nothing else. Keep commands, math, citations, labels and facts as they are. Answer with the new passage only, as LaTeX source, without explanation or code fences.',
  write:
    'You write LaTeX source from a short description, such as a table, an equation or a figure. Use common packages. Answer with the LaTeX for that part only, without a preamble, explanation or code fences.',
};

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
    if (body.url !== undefined) {
      const url = String(body.url).trim().replace(/\/+$/, '');
      if (url && !/^https?:\/\//i.test(url)) throw new HttpError(400, 'The address must start with http:// or https://');
      setSetting(this.db, 'ai_url', url);
    }
    if (body.model !== undefined) setSetting(this.db, 'ai_model', String(body.model).trim());
    if (body.key !== undefined) setSetting(this.db, 'ai_key', body.key ? this.secrets.seal(String(body.key).trim()) : '');
    return this.publicSettings();
  }

  async ask(userId: string, task: AiTask, input: { text?: unknown; instruction?: unknown; context?: unknown }): Promise<{ text: string }> {
    const { url, model, key } = this.settings();
    if (!url || !model) throw new HttpError(400, 'Writing help is off. An admin can set a model under Account.');
    if (!SYSTEM[task]) throw new HttpError(400, 'Unknown request');
    if ((this.active.get(userId) ?? 0) >= 2) throw new HttpError(429, 'Two requests are already running. Wait for one to finish.');
    const cut = (v: unknown, n: number) => String(v ?? '').slice(0, n);
    const parts = [cut(input.instruction, 2000), cut(input.text, 12_000), cut(input.context, 6000)];
    const content = [parts[0] && `Instruction: ${parts[0]}`, parts[1] && `Text:\n${parts[1]}`, parts[2] && `Context:\n${parts[2]}`]
      .filter(Boolean)
      .join('\n\n');
    this.active.set(userId, (this.active.get(userId) ?? 0) + 1);
    try {
      const res = await fetch(`${url}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify({
          model,
          stream: false,
          messages: [
            { role: 'system', content: SYSTEM[task] },
            { role: 'user', content },
          ],
        }),
        signal: AbortSignal.timeout(180_000),
      });
      const data = (await res.json().catch(() => null)) as { choices?: { message?: { content?: string } }[]; error?: { message?: string } | string } | null;
      if (!res.ok) {
        const why = typeof data?.error === 'string' ? data.error : data?.error?.message;
        throw new HttpError(502, `The model server answered ${res.status}${why ? `: ${why.slice(0, 300)}` : ''}`);
      }
      let text = data?.choices?.[0]?.message?.content ?? '';
      // Some local models print their reasoning first.
      text = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      if (task !== 'fix') text = /^```[a-z]*\n([\s\S]*?)\n?```$/i.exec(text)?.[1] ?? text;
      if (!text) throw new HttpError(502, 'The model answered with nothing. Try again, or pick another model.');
      return { text };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(
        502,
        (e as Error).name === 'TimeoutError' ? 'No answer in three minutes. Try less text.' : `Could not reach the model server at ${url}`,
      );
    } finally {
      this.active.set(userId, (this.active.get(userId) ?? 1) - 1);
    }
  }
}
