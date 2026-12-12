/** Exact decimal arithmetic for the consumption and income tax calculations. */
function gcd(a, b) {
  a = a < 0n ? -a : a;
  while (b) [a, b] = [b, a % b];
  return a || 1n;
}

export function rational(n, d = 1n) {
  if (d === 0n) throw new TypeError('Denominador fiscal inválido.');
  if (d < 0n) { n = -n; d = -d; }
  const common = gcd(n, d);
  return {n:n / common, d:d / common};
}

export function decimal(value) {
  if (value && typeof value === 'object' && typeof value.numerator === 'string' && typeof value.denominator === 'string') {
    return rational(BigInt(value.numerator), BigInt(value.denominator));
  }
  const match = /^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(String(value));
  if (!match) throw new TypeError('Valor fiscal decimal inválido.');
  const fraction = match[3] || '';
  const digits = BigInt(match[2] + fraction) * (match[1] === '-' ? -1n : 1n);
  const scale = fraction.length - Number(match[4] || 0);
  if (Math.abs(scale) > 100) throw new TypeError('Precisão fiscal fora do limite.');
  return scale >= 0 ? rational(digits, 10n ** BigInt(scale)) : rational(digits * 10n ** BigInt(-scale));
}

export const add = (a, b) => rational(a.n * b.d + b.n * a.d, a.d * b.d);
export const sub = (a, b) => rational(a.n * b.d - b.n * a.d, a.d * b.d);
export const mul = (a, b) => rational(a.n * b.n, a.d * b.d);
export const div = (a, b) => rational(a.n * b.d, a.d * b.n);
export function compare(a, b) {
  const difference = a.n * b.d - b.n * a.d;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}
export const zero = () => rational(0n);
export const positive = value => value.n > 0n ? value : zero();
export const total = values => values.reduce(add, zero());
export const amount = value => Number(value.n) / Number(value.d);
export const exact = value => ({numerator:value.n.toString(), denominator:value.d.toString()});

/** Round half up to an integer number of cents, including signed reversals. */
export function roundedCents(value) {
  const negative = value.n < 0n;
  const numerator = (negative ? -value.n : value.n) * 100n;
  const cents = (numerator * 2n + value.d) / (value.d * 2n);
  const result = Number(negative ? -cents : cents);
  if (!Number.isSafeInteger(result)) throw new TypeError('Tributo acima do limite seguro em centavos.');
  return result;
}

/** Add amounts already posted in cents. Do not use for rates or intermediate bases. */
export function sumPosted(values) {
  let cents=0;
  for(const value of values){
    const part=Math.round(value*100);
    if(!Number.isSafeInteger(part)||!Number.isSafeInteger(cents+part))
      throw new TypeError('Soma monetária acima do limite seguro em centavos.');
    cents+=part;
  }
  return cents/100;
}
