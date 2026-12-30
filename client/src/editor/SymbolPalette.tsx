import { useMemo, useState } from 'react';
import { Icon } from '../components/ui';

/** Each entry is "character command extra search words". Our own list, written by hand from the standard and AMS symbol sets. */
const SETS: Record<string, string> = {
  Greek:
    'α alpha|β beta|γ gamma|δ delta|ϵ epsilon|ε varepsilon|ζ zeta|η eta|θ theta|ϑ vartheta|ι iota|κ kappa|λ lambda|μ mu|ν nu|ξ xi|π pi|ϖ varpi|ρ rho|ϱ varrho|σ sigma|ς varsigma|τ tau|υ upsilon|ϕ phi|φ varphi|χ chi|ψ psi|ω omega|Γ Gamma|Δ Delta|Θ Theta|Λ Lambda|Ξ Xi|Π Pi|Σ Sigma|Υ Upsilon|Φ Phi|Ψ Psi|Ω Omega',
  Operators:
    '± pm plus minus|∓ mp minus plus|× times multiply cross|÷ div divide|⋅ cdot dot product|∗ ast|⋆ star|∘ circ compose degree|∙ bullet|⊕ oplus direct sum|⊖ ominus|⊗ otimes tensor|⊙ odot|† dagger adjoint|‡ ddagger|∩ cap intersection|∪ cup union|⊎ uplus|⊓ sqcap|⊔ sqcup|∨ vee or|∧ wedge and|∖ setminus|≀ wr|⨿ amalg|∑ sum|∏ prod product|∐ coprod|∫ int integral|∬ iint|∭ iiint|∮ oint contour|⋂ bigcap|⋃ bigcup|⨁ bigoplus|⨂ bigotimes|⋀ bigwedge|⋁ bigvee|√ sqrt{x} root|∂ partial derivative|∇ nabla gradient del|d mathrm{d} differential',
  Relations:
    '≤ leq less equal|≥ geq greater equal|≠ neq not equal|≈ approx|≡ equiv equivalent identical|∼ sim similar|≃ simeq|≅ cong congruent|∝ propto proportional|≪ ll much less|≫ gg much greater|≺ prec|≻ succ|⪯ preceq|⪰ succeq|⊂ subset|⊃ supset|⊆ subseteq|⊇ supseteq|⊈ nsubseteq|∈ in element|∋ ni|∉ notin not in|∥ parallel|⊥ perp perpendicular|⊢ vdash|⊨ models|≍ asymp|≐ doteq|≜ triangleq defined|≲ lesssim|≳ gtrsim|∣ mid divides|∤ nmid|⋈ bowtie',
  Arrows:
    '→ to right arrow|← leftarrow gets|↔ leftrightarrow|⇒ Rightarrow implies|⇐ Leftarrow|⇔ Leftrightarrow iff|↦ mapsto|⟶ longrightarrow|⟵ longleftarrow|⟹ implies|⟺ iff|↑ uparrow|↓ downarrow|↕ updownarrow|⇑ Uparrow|⇓ Downarrow|↗ nearrow|↘ searrow|↙ swarrow|↖ nwarrow|↪ hookrightarrow injection|↩ hookleftarrow|↠ twoheadrightarrow surjection|⇌ rightleftharpoons equilibrium|⇀ rightharpoonup|⇝ rightsquigarrow leads to',
  Letters:
    'ℝ mathbb{R} real numbers|ℂ mathbb{C} complex|ℤ mathbb{Z} integers|ℕ mathbb{N} natural|ℚ mathbb{Q} rational|𝔼 mathbb{E} expectation|ℙ mathbb{P} probability|𝟙 mathbb{1} indicator|ℋ mathcal{H} hamiltonian hilbert|ℒ mathcal{L} lagrangian loss|𝒪 mathcal{O} order|𝒩 mathcal{N} normal|ℱ mathcal{F} fourier|𝒟 mathcal{D}|ℏ hbar planck|ℓ ell|ℑ Im imaginary|ℜ Re real part|ℵ aleph|℘ wp|ı imath|ȷ jmath|𝐱 mathbf{x} bold vector|𝔤 mathfrak{g} fraktur',
  Logic:
    '∀ forall for all|∃ exists|∄ nexists|¬ neg not|⊤ top true|⊥ bot false|∅ emptyset empty|∅ varnothing empty|∞ infty infinity|∴ therefore|∵ because|□ square qed|■ blacksquare qed|… ldots dots|⋯ cdots dots|⋮ vdots dots|⋱ ddots dots|∠ angle|△ triangle|♮ natural|♯ sharp|♭ flat|★ bigstar|✓ checkmark',
  Accents:
    'x̂ hat{x}|x̄ bar{x} mean|x̃ tilde{x}|x⃗ vec{x} vector|ẋ dot{x} time derivative|ẍ ddot{x}|x̌ check{x}|x̆ breve{x}|x̊ mathring{x}|x̂y widehat{xy}|x̃y widetilde{xy}|x̅y̅ overline{xy}|x̲y̲ underline{xy}|⏞ overbrace{x}^{n}|⏟ underbrace{x}_{n}',
  Structures:
    'a⁄b frac{a}{b} fraction|(n k) binom{n}{k} binomial|xⁿ x^{n} power superscript|xₙ x_{n} index subscript|(…) left( x \\right) scaled brackets|[…] left[ x \\right]|{…} left\\{ x \\right\\}|⟨…⟩ langle x \\rangle bracket expectation|‖…‖ lVert x \\rVert norm|∣…∣ lvert x \\rvert absolute|⌊…⌋ lfloor x \\rfloor floor|⌈…⌉ lceil x \\rceil ceiling|lim lim_{x \\to 0} limit|∑ⁿ sum_{i=1}^{n} sum limits|∫ᵇ int_{a}^{b} integral limits|(▦) begin{pmatrix} a & b \\\\ c & d \\end{pmatrix} matrix|{▤ begin{cases} a & x>0 \\\\ b & x\\leq 0 \\end{cases} cases piecewise',
};

interface Sym {
  char: string;
  tex: string;
  hay: string;
  set: string;
}

const ALL: Sym[] = Object.entries(SETS).flatMap(([set, list]) =>
  list.split('|').map((item) => {
    const cut = item.indexOf(' ', set === 'Structures' && item.startsWith('(n k)') ? 4 : 1);
    const char = item.slice(0, cut);
    const rest = item.slice(cut + 1);
    let end = rest.length;
    // The command ends at the first space outside braces that starts a plain word; structures keep their inner spaces.
    if (/^(left|langle|lVert|lvert|lfloor|lceil|begin)/.test(rest))
      end = /^(?:.*\\(?:right\S*|rangle|rVert|rvert|rfloor|rceil|end\{\w+\}))/.exec(rest)?.[0].length ?? rest.length;
    else {
      let depth = 0;
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === '{') depth++;
        else if (rest[i] === '}') depth--;
        else if (rest[i] === ' ' && depth === 0) {
          end = i;
          break;
        }
      }
    }
    const body = rest.slice(0, end);
    const tex = /^x[\^_]/.test(body) ? body : `\\${body}`;
    return { char, tex, hay: `${rest} ${set}`.toLowerCase(), set };
  }),
);

export function SymbolPalette({ onInsert, onClose }: { onInsert: (tex: string) => void; onClose: () => void }) {
  const [tab, setTab] = useState('Greek');
  const [query, setQuery] = useState('');
  const [recent, setRecent] = useState<string[]>(() => JSON.parse(localStorage.getItem('ool.symbols') ?? '[]'));
  const shown = useMemo(() => {
    const words = query.toLowerCase().replace(/\\/g, '').split(/\s+/).filter(Boolean);
    if (words.length) return ALL.filter((s) => words.every((w) => s.hay.includes(w))).slice(0, 80);
    if (tab === 'Recent') return recent.map((t) => ALL.find((s) => s.tex === t)).filter((s): s is Sym => !!s);
    return ALL.filter((s) => s.set === tab);
  }, [query, tab, recent]);
  const pick = (s: Sym) => {
    const next = [s.tex, ...recent.filter((t) => t !== s.tex)].slice(0, 30);
    setRecent(next);
    localStorage.setItem('ool.symbols', JSON.stringify(next));
    onInsert(s.tex);
  };
  return (
    <div className="symbol-palette">
      <div className="symbol-head">
        <div className="search small">
          <Icon name="search" size={13} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search symbols" aria-label="Search symbols" />
        </div>
        <div className="symbol-tabs" role="group" aria-label="Kinds of symbols">
          {[...(recent.length ? ['Recent'] : []), ...Object.keys(SETS)].map((t) => (
            <button key={t} className={!query && tab === t ? 'active' : ''} aria-pressed={!query && tab === t} onClick={() => (setTab(t), setQuery(''))}>
              {t}
            </button>
          ))}
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close symbols">
          <Icon name="close" />
        </button>
      </div>
      <div className="symbol-grid">
        {shown.map((s) => (
          // Keep the focus in the text, so the symbol lands at the cursor.
          <button key={s.set + s.tex} title={s.tex} aria-label={s.tex} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(s)}>
            {s.char}
          </button>
        ))}
        {shown.length === 0 && <span className="muted small">Nothing found. Search by name or command.</span>}
      </div>
    </div>
  );
}
