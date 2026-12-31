/**
 * Decimal numbers as they are written in a paper: n × 10^e. With 0.1 + 0.2 in binary, the last digit of a
 * sum would decide whether two results agree. Works to 28 digits and rounds ties to even, like Python's
 * `decimal`, so that the answers are those of the AI Research Auditor.
 */
const DIGITS = 28;

const size = (n: bigint) => (n < 0n ? -n : n);
const length = (n: bigint) => size(n).toString().length;
const ten = (k: number) => 10n ** BigInt(k);

/** Takes `k` digits off the end. `more` says that something not zero was cut off before. */
function drop(n: bigint, k: number, more = false): bigint {
  const by = ten(k);
  const whole = size(n) / by;
  const twice = (size(n) % by) * 2n;
  const up = twice > by || (twice === by && (more || whole % 2n === 1n));
  const out = up ? whole + 1n : whole;
  return n < 0n ? -out : out;
}

function make(n: bigint, e: number, more = false): Dec {
  const extra = length(n) - DIGITS;
  if (extra <= 0) return new Dec(n, e);
  const out = drop(n, extra, more);
  return length(out) > DIGITS ? new Dec(out / 10n, e + extra + 1) : new Dec(out, e + extra);
}

function rootOf(n: bigint): bigint {
  if (n < 2n) return n;
  let x = ten(Math.ceil(length(n) / 2));
  for (;;) {
    const next = (x + n / x) / 2n;
    if (next >= x) return x;
    x = next;
  }
}

export class Dec {
  constructor(
    readonly n: bigint,
    readonly e: number,
  ) {}

  static readonly zero = new Dec(0n, 0);
  static readonly one = new Dec(1n, 0);

  static of(text: string | number): Dec {
    const m = /^([-+]?)(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?$/.exec(String(text));
    if (!m || !(m[2] || m[3])) throw new Error(`Not a number: ${text}`);
    const n = BigInt(m[2] + (m[3] ?? ''));
    return new Dec(m[1] === '-' ? -n : n, Number(m[4] ?? 0) - (m[3]?.length ?? 0));
  }

  private at(e: number): bigint {
    return this.n * ten(this.e - e);
  }
  add(o: Dec): Dec {
    // Two numbers this far apart don't touch, and lining them up would take a digit for each zero between.
    if (!this.n) return make(o.n, o.e);
    if (!o.n) return make(this.n, this.e);
    const [a, b] = this.top >= o.top ? [this, o] : [o, this];
    if (a.top - b.top > 3 * DIGITS + length(a.n)) return make(a.n * ten(DIGITS) + (b.n < 0n ? -1n : 1n), a.e - DIGITS);
    const e = Math.min(this.e, o.e);
    return make(this.at(e) + o.at(e), e);
  }
  sub(o: Dec): Dec {
    return this.add(o.neg());
  }
  mul(o: Dec): Dec {
    return make(this.n * o.n, this.e + o.e);
  }
  div(o: Dec): Dec {
    if (!o.n) throw new Error('Division by zero');
    const k = Math.max(0, DIGITS + 2 + length(o.n) - length(this.n));
    const up = this.n * ten(k);
    let n = up / o.n;
    let e = this.e - o.e - k;
    const exact = n * o.n === up;
    if (exact) while (e < this.e - o.e && n % 10n === 0n) [n, e] = [n / 10n, e + 1];
    return make(n, e, !exact);
  }
  pow(k: number): Dec {
    let out = Dec.one;
    for (let i = 0; i < Math.abs(k); i++) out = out.mul(this);
    return k < 0 ? Dec.one.div(out) : out;
  }
  sqrt(): Dec {
    if (this.n < 0n) throw new Error('The root of a negative number');
    if (!this.n) return new Dec(0n, Math.floor(this.e / 2));
    let k = Math.max(0, 2 * (DIGITS + 2) - length(this.n));
    if ((this.e - k) % 2) k++;
    const up = this.n * ten(k);
    let n = rootOf(up);
    let e = (this.e - k) / 2;
    const exact = n * n === up;
    if (exact) while (e < Math.floor(this.e / 2) && n % 10n === 0n) [n, e] = [n / 10n, e + 1];
    return make(n, e, !exact);
  }
  neg(): Dec {
    return new Dec(-this.n, this.e);
  }
  abs(): Dec {
    return this.n < 0n ? this.neg() : this;
  }
  /** This number times 10^by. */
  scale(by: number): Dec {
    return new Dec(this.n, this.e + by);
  }
  cmp(o: Dec): number {
    const [a, b] = [this.sign, o.sign];
    if (a !== b) return a - b;
    if (!a) return 0;
    if (this.top !== o.top) return this.top > o.top ? a : -a;
    const e = Math.min(this.e, o.e);
    const [x, y] = [this.at(e), o.at(e)];
    return x === y ? 0 : x > y ? 1 : -1;
  }
  eq(o: Dec): boolean {
    return this.cmp(o) === 0;
  }
  lte(o: Dec): boolean {
    return this.cmp(o) <= 0;
  }
  /** Without the zeros at the end. */
  trim(): Dec {
    if (!this.n) return Dec.zero;
    let { n, e } = this;
    while (n % 10n === 0n) [n, e] = [n / 10n, e + 1];
    return new Dec(n, e);
  }
  get sign(): -1 | 0 | 1 {
    return this.n < 0n ? -1 : this.n > 0n ? 1 : 0;
  }
  get isZero(): boolean {
    return this.n === 0n;
  }
  /** The power of ten of the first digit. */
  private get top(): number {
    return this.e + length(this.n) - 1;
  }
  toString(): string {
    const digits = size(this.n).toString();
    const minus = this.n < 0n ? '-' : '';
    const top = this.e + digits.length - 1;
    if (this.e <= 0 && top >= -6) {
      if (!this.e) return minus + digits;
      const whole = digits.padStart(1 - this.e, '0');
      return `${minus}${whole.slice(0, this.e)}.${whole.slice(this.e)}`;
    }
    const rest = digits.length > 1 ? `.${digits.slice(1)}` : '';
    return `${minus}${digits[0]}${rest}E${top < 0 ? '-' : '+'}${Math.abs(top)}`;
  }
}

export const smaller = (a: Dec, b: Dec) => (b.cmp(a) < 0 ? b : a);
export const larger = (a: Dec, b: Dec) => (b.cmp(a) > 0 ? b : a);
