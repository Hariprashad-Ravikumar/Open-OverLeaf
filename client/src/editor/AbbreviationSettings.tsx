import { useState } from 'react';
import { Icon } from '../components/ui';
import { EXAMPLES, type Abbreviation } from './abbreviations';

const EMPTY: Abbreviation = { key: '', text: '', auto: false, math: false, on: true };

/** Why an entry can't work, or null. */
export function wrongWith(a: Abbreviation, others: Abbreviation[]): string | null {
  if (!a.key) return 'Type the letters or signs that you want to write.';
  if (/\s/.test(a.key)) return "It can't have spaces in it.";
  if (!a.text) return 'Type the LaTeX that takes its place.';
  if (others.some((o) => o.key === a.key)) return `${a.key} is in your list already.`;
  if (a.auto && a.text.includes(a.key) && !/\\/.test(a.text)) return 'The result has the same letters in it, so it would never end.';
  return null;
}

/** The list of a person's own short words, and the examples that they can switch on. */
export function AbbreviationSettings({ list, onChange }: { list: Abbreviation[]; onChange: (list: Abbreviation[]) => void }) {
  /** The one being changed: its place in the list, or -1 for a new one. */
  const [editing, setEditing] = useState<{ at: number; draft: Abbreviation } | null>(null);
  const examples = EXAMPLES.filter((e) => !list.some((a) => a.key === e.key));
  const replace = (at: number, a: Abbreviation | null) =>
    onChange(a ? (at < 0 ? [...list, a] : list.map((x, i) => (i === at ? a : x))) : list.filter((_, i) => i !== at));
  return (
    <div className="abbr">
      <p className="muted small">
        Write a short word and press Tab, and your LaTeX takes its place. Tab then goes to $1, $2 and the rest, and ends at $0. These stay in this browser.
      </p>
      {list.length > 0 && (
        <ul className="abbr-list" aria-label="Your shortcuts">
          {list.map((a, i) =>
            editing?.at === i ? (
              <li key={a.key}>
                <Form
                  draft={editing.draft}
                  others={list.filter((_, k) => k !== i)}
                  onSave={(x) => (replace(i, x), setEditing(null))}
                  onCancel={() => setEditing(null)}
                />
              </li>
            ) : (
              <Row
                key={a.key}
                a={a}
                onToggle={(on) => replace(i, { ...a, on })}
                onEdit={() => setEditing({ at: i, draft: a })}
                onDelete={() => replace(i, null)}
              />
            ),
          )}
        </ul>
      )}
      {editing?.at === -1 ? (
        <Form draft={editing.draft} others={list} onSave={(x) => (replace(-1, x), setEditing(null))} onCancel={() => setEditing(null)} />
      ) : (
        <button onClick={() => setEditing({ at: -1, draft: EMPTY })}>
          <Icon name="plus" /> Add a shortcut
        </button>
      )}
      {examples.length > 0 && (
        <>
          <h3>Examples to switch on</h3>
          <ul className="abbr-list" aria-label="Examples">
            {examples.map((a) => (
              <Row key={a.key} a={a} onToggle={() => replace(-1, { ...a, on: true })} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Row({ a, onToggle, onEdit, onDelete }: { a: Abbreviation; onToggle: (on: boolean) => void; onEdit?: () => void; onDelete?: () => void }) {
  const how = [a.auto ? 'as you type' : 'with Tab', a.math && 'in formulas'].filter(Boolean).join(', ');
  return (
    <li className="abbr-row">
      <kbd>{a.key}</kbd>
      <code title={a.text}>{a.text.replace(/\s*\n\s*/g, ' ')}</code>
      <span className="muted small">{how}</span>
      {onEdit && (
        <button className="icon-btn" onClick={onEdit} title="Change" aria-label={`Change ${a.key}`}>
          <Icon name="edit" />
        </button>
      )}
      {onDelete && (
        <button className="icon-btn" onClick={onDelete} title="Delete" aria-label={`Delete ${a.key}`}>
          <Icon name="trash" />
        </button>
      )}
      <button className={`switch ${a.on ? 'on' : ''}`} role="switch" aria-checked={a.on} aria-label={`Use ${a.key}`} onClick={() => onToggle(!a.on)}>
        <span />
      </button>
    </li>
  );
}

function Form({ draft, others, onSave, onCancel }: { draft: Abbreviation; others: Abbreviation[]; onSave: (a: Abbreviation) => void; onCancel: () => void }) {
  const [a, setA] = useState(draft);
  const [tried, setTried] = useState(false);
  const wrong = wrongWith(a, others);
  return (
    <form
      className="abbr-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (wrong) setTried(true);
        else onSave(a);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        // Closes the form and not the whole window.
        e.preventDefault();
        onCancel();
      }}
    >
      <label>
        What you write
        <input autoFocus value={a.key} maxLength={20} spellCheck={false} placeholder="ali" onChange={(e) => setA({ ...a, key: e.target.value })} />
      </label>
      <label>
        What it becomes
        <textarea
          rows={Math.min(8, Math.max(2, a.text.split('\n').length))}
          value={a.text}
          maxLength={5000}
          spellCheck={false}
          placeholder={'\\begin{align}\n  $1\n\\end{align}'}
          onChange={(e) => setA({ ...a, text: e.target.value })}
        />
      </label>
      <label className="abbr-check">
        <input type="checkbox" checked={a.auto} onChange={(e) => setA({ ...a, auto: e.target.checked })} /> Change it as I type, without Tab
      </label>
      <label className="abbr-check">
        <input type="checkbox" checked={a.math} onChange={(e) => setA({ ...a, math: e.target.checked })} /> Only in formulas
      </label>
      {tried && wrong && (
        <p className="abbr-wrong" role="alert">
          {wrong}
        </p>
      )}
      <div className="row">
        <button type="submit" className="primary">
          Save
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
