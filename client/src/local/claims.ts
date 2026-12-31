import { aiAddress, askModel, isTask, type AiInput, type AiSettings } from '../../../shared/ai';
import { findingQuestions, Judge } from '../../../shared/claims/judge';
import type { Library } from '../../../shared/claims/own';
import { passagesOfPdf } from '../../../shared/claims/pdf';
import { checkingClaims, claimsWork, type ClaimsInput, type PaperText } from '../../../shared/claims/report';
import { HttpError } from '../../../shared/errors';
import type { Finding } from '../../../shared/submit';
import type { Store } from './store';

/** What a project brings: its main document and its text files. */
type Paper = Pick<ClaimsInput, 'main' | 'files' | 'label' | 'suggestions'>;

/** Does something long in turns, so that the page can still be used. */
async function inTurns<T>(steps: Generator<void, T>): Promise<T> {
  for (let since = performance.now(); ;) {
    const r = steps.next();
    if (r.done) return r.value;
    if (performance.now() - since > 12) {
      await new Promise((go) => setTimeout(go));
      since = performance.now();
    }
  }
}

/** The person's own chat model, asked from this page. Off until they set an address. */
export class LocalModel {
  private settings: AiSettings = { url: '', model: '', key: '' };
  constructor(private store: Store) {}
  async load() {
    this.settings = { ...this.settings, ...(await this.store.get<AiSettings>('ai')) };
  }
  get enabled() {
    return !!(this.settings.url && this.settings.model);
  }
  get about() {
    return this.enabled && URL.canParse(this.settings.url) ? { host: new URL(this.settings.url).host, name: this.settings.model } : null;
  }
  shown() {
    const { url, model, key } = this.settings;
    return { url, model, hasKey: !!key, enabled: this.enabled };
  }
  async change(body: Record<string, unknown>) {
    const next = { ...this.settings };
    if (body.url !== undefined) next.url = aiAddress(body.url);
    if (body.model !== undefined) next.model = String(body.model).trim();
    if (body.key !== undefined) next.key = String(body.key).trim();
    await this.store.save({ ai: next.url || next.model || next.key ? next : undefined });
    this.settings = next;
    return this.shown();
  }
  async ask(task: unknown, input: AiInput): Promise<{ text: string }> {
    if (!this.enabled) throw new HttpError(400, 'Writing help is off. You can set a model under This browser.');
    if (!isTask(task)) throw new HttpError(400, 'Unknown request');
    try {
      return { text: await askModel(this.settings, task, input) };
    } catch (e) {
      // A page is told no more than that it didn't work.
      if (/^Could not reach/.test((e as Error).message))
        throw new HttpError(
          502,
          `${(e as Error).message}. It has to allow this page: Ollama does when it is started with OLLAMA_ORIGINS=${globalThis.location?.origin ?? ''}`,
        );
      throw e;
    }
  }
}

/** The part "Claims" of Submit without a server. arXiv doesn't let other pages read its papers, so their text comes from PDFs. */
export class LocalClaims {
  private judge = new Judge();
  private numbers = new WeakMap<PaperText, Library>();
  /** The texts of the papers that a project cites, by key. */
  private texts = new Map<string, Map<string, PaperText>>();

  constructor(
    private store: Store,
    private model: LocalModel,
  ) {}

  /** The records that belong to a project, for when it is deleted. */
  static readonly kind = 'cited';

  private async read(id: string) {
    let known = this.texts.get(id);
    if (!known) {
      const from = `cited/${id}/`;
      known = new Map((await this.store.list<PaperText>(from)).map(([k, t]) => [k.slice(from.length), t]));
      this.texts.set(id, known);
    }
    return known;
  }
  private async input(id: string, paper: Paper): Promise<ClaimsInput> {
    const texts = await this.read(id);
    return { ...paper, canFetch: false, paper: (key) => texts.get(key) ?? null };
  }

  /** The line about numbers in the check of the whole paper. */
  async work(paper: Paper): Promise<Finding[]> {
    try {
      return claimsWork(await inTurns(checkingClaims({ ...paper, canFetch: false, paper: () => null })));
    } catch {
      return [];
    }
  }

  async answer(what: string, id: string, paper: () => Paper | Promise<Paper>, key: string, json: Record<string, unknown>): Promise<unknown> {
    switch (what) {
      case 'GET /claims':
        return {
          ...(await inTurns(checkingClaims({ ...(await this.input(id, await paper())), cache: this.numbers }))),
          fetching: null,
          model: this.model.about,
        };
      case 'PUT /claims/paper': {
        if (!key || !Array.isArray(json.pages)) throw new HttpError(400, 'The PDF could not be read');
        const passages = passagesOfPdf(json.pages.map(String));
        if (passages.reduce((n, p) => n + p.text.length, 0) < 200) throw new HttpError(400, 'There is no text in this PDF. It may be a scan.');
        const text: PaperText = { from: 'PDF', at: Date.now(), passages };
        await this.store.save({ [`cited/${id}/${key}`]: text });
        (await this.read(id)).set(key, text);
        return { ok: true };
      }
      case 'DELETE /claims/paper':
        await this.store.save({ [`cited/${id}/${key}`]: undefined });
        (await this.read(id)).delete(key);
        return { ok: true };
      case 'GET /claims/model':
        return this.judge.state(id);
      case 'POST /claims/model': {
        const list = await inTurns(findingQuestions(await this.input(id, await paper())));
        return this.judge.start(id, list, async (text, context) => (await this.model.ask('judge', { text, context })).text);
      }
      case 'DELETE /claims/model':
        return this.judge.stop(id);
      default:
        throw new HttpError(404, 'arXiv does not let other pages read its papers, so this needs a server. A PDF works here.');
    }
  }
}
