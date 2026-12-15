import { UserError } from './errors.js';

export function str(value, field, { max = 500, required = false, trim = true } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new UserError(`${field} is required`);
    return '';
  }
  if (typeof value !== 'string') throw new UserError(`${field} must be text`);
  // SQLite cuts text off at a NUL character, so "a\0b" would be saved as "a". Drop them.
  const clean = value.includes('\0') ? value.replaceAll('\0', '') : value;
  const v = trim ? clean.trim() : clean;
  if (required && !v) throw new UserError(`${field} cannot be empty`);
  if (v.length > max) throw new UserError(`${field} is too long (max ${max} characters)`);
  return v;
}

// Plain decimal text only: Number() alone would also take "0x10", "1e3" and "   " (as 0).
const DECIMAL_RE = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const blank = (v) => v === null || v === undefined || (typeof v === 'string' && !v.trim());
const fromText = (v) => (typeof v !== 'string' ? v : DECIMAL_RE.test(v.trim()) ? Number(v.trim()) : NaN);

export function int(value, field, { min = -Infinity, max = Infinity, nullable = false } = {}) {
  if (blank(value)) {
    if (nullable) return null;
    throw new UserError(`${field} is required`);
  }
  const n = fromText(value);
  if (!Number.isInteger(n)) throw new UserError(`${field} must be a whole number`);
  if (n < min || n > max) throw new UserError(`${field} must be between ${min} and ${max}`);
  return n;
}

/** Bounds default to a trillion either way, so sums of saved numbers stay finite. */
export function num(value, field, { min = -1e12, max = 1e12, nullable = false } = {}) {
  if (blank(value)) {
    if (nullable) return null;
    throw new UserError(`${field} is required`);
  }
  const n = fromText(value);
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new UserError(`${field} must be a number`);
  if (n < min || n > max) throw new UserError(`${field} must be between ${min} and ${max}`);
  return n;
}

export function oneOf(value, field, options) {
  if (!options.includes(value)) throw new UserError(`${field} must be one of: ${options.join(', ')}`);
  return value;
}

/**
 * Reads a typed amount. Accepts "1234.56", "1,234.56", "$1,234.56", and the
 * decimal-comma forms "12,50" and "1.234,56". Refuses anything ambiguous, such
 * as "1.234" (one dollar or a thousand?), rather than guess.
 */
function parseAmountText(text) {
  const t = text.replace(/[\s$€£¥\u00a0']/g, '');
  if (/^[+-]?(\d+|\d{1,3}(,\d{3})+)(\.\d{1,2})?$/.test(t)) return Number(t.replaceAll(',', ''));
  if (/^[+-]?(\d+|\d{1,3}(\.\d{3})+),\d{1,2}$/.test(t)) return Number(t.replaceAll('.', '').replace(',', '.'));
  if (/^[+-]?\d{1,3}(\.\d{3})+$/.test(t)) return NaN; // "1.234": thousands or decimals, cannot tell
  if (/^[+-]?\.\d{1,2}$/.test(t)) return Number(t);
  return NaN;
}

/** n * 100 rounded half away from zero, without float drift (1.005 is 101, not 100). */
function toCents(n) {
  const shifted = String(n).includes('e') ? n * 100 : Number(`${n}e2`);
  return Math.sign(shifted) * Math.round(Math.abs(shifted));
}

/** Converts 12, 12.5, "12.50", "$1,234.56", "12,50" to integer cents. */
export function cents(value, field = 'amount') {
  let n = value;
  if (typeof n === 'string') n = parseAmountText(n);
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new UserError(`${field} must be an amount like 12.50 (got ${JSON.stringify(value)})`);
  const c = toCents(n);
  if (c <= 0) throw new UserError(`${field} must be greater than zero`);
  if (c > 1e12) throw new UserError(`${field} is unrealistically large`);
  return c;
}

/** Like cents(), but blank or zero (in any spelling, "0,00" included) means 0. */
export function centsOrZero(value, field = 'amount') {
  if (blank(value) || value === 0) return 0;
  const n = typeof value === 'string' ? parseAmountText(value) : value;
  if (n === 0) return 0;
  return cents(value, field);
}

export const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;
