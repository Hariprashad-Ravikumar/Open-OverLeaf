import { useState } from 'react';
import { api } from '../api';
import { save, useLoaded } from './loaded';
import { Part } from './Part';

interface Help {
  url: string;
  model: string;
  hasKey: boolean;
  enabled: boolean;
}

/** The chat model that people can ask, if any. `here` is the edition without a server, where the page itself asks it. */
export function WritingHelp({ here }: { here?: boolean }) {
  const { data: s, setData, wait } = useLoaded<Help>('/api/admin/ai');
  const [key, setKey] = useState('');
  const send = async (body: Record<string, string>, done: string) => {
    if (await save(async () => setData(await api<Help>('PUT', '/api/admin/ai', body)), done)) setKey('');
  };
  return (
    <Part
      title={here ? 'Your own AI model' : 'Writing help'}
      lead={
        <>
          Explains errors, rewrites passages and looks up what a cited paper says, with a model you choose.{' '}
          {s && (s.enabled ? 'It is on.' : 'It is off, and nothing needs it.')}
        </>
      }
    >
      <p>
        The model can run on your own machine, for example with Ollama, or at a service with your own key. Text is sent only when someone presses a button, and
        only to this address. The answers arrive as suggestions.
      </p>
      {here && (
        <p>
          This page asks the address itself. Ollama answers it when it is started with <code>OLLAMA_ORIGINS={location.origin}</code>. Safari may refuse an
          address without https. The key is kept in this browser, readable by anyone who uses it.
        </p>
      )}
      {wait}
      {s && (
        <form onSubmit={(e) => (e.preventDefault(), void send({ url: s.url, model: s.model, ...(key ? { key } : {}) }, 'Saved'))}>
          <div className="grid2">
            <label>
              Address
              <input value={s.url} onChange={(e) => setData({ ...s, url: e.target.value })} placeholder="http://localhost:11434/v1" />
            </label>
            <label>
              Model
              <input value={s.model} onChange={(e) => setData({ ...s, model: e.target.value })} placeholder="qwen3:8b" />
            </label>
          </div>
          <label>
            Key {s.hasKey && <span className="hint">One is saved. Leave this empty to keep it.</span>}
            <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Not needed for Ollama" autoComplete="off" />
          </label>
          <div className="row">
            <button>{here ? 'Save the model' : 'Save writing help'}</button>
            {s.enabled && (
              <button type="button" className="ghost" onClick={() => void send({ url: '', model: '', key: '' }, 'Writing help is off')}>
                Turn off
              </button>
            )}
          </div>
        </form>
      )}
    </Part>
  );
}
