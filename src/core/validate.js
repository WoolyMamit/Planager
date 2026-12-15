import { UserError } from './errors.js';

export function str(value, field, { max = 500, required = false, trim = true } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new UserError(`${field} is required`);
    return '';
  }
  if (typeof value !== 'string') throw new UserError(`${field} must be text`);
  const v = trim ? value.trim() : value;
  if (required && !v) throw new UserError(`${field} cannot be empty`);
  if (v.length > max) throw new UserError(`${field} is too long (max ${max} characters)`);
  return v;
}

export function int(value, field, { min = -Infinity, max = Infinity, nullable = false } = {}) {
  if (value === null || value === undefined || value === '') {
    if (nullable) return null;
    throw new UserError(`${field} is required`);
  }
  const n = typeof value === 'string' ? Number(value.trim()) : value;
  if (!Number.isInteger(n)) throw new UserError(`${field} must be a whole number`);
  if (n < min || n > max) throw new UserError(`${field} must be between ${min} and ${max}`);
  return n;
}

export function num(value, field, { min = -Infinity, max = Infinity, nullable = false } = {}) {
  if (value === null || value === undefined || value === '') {
    if (nullable) return null;
    throw new UserError(`${field} is required`);
  }
  const n = typeof value === 'string' ? Number(value.trim()) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new UserError(`${field} must be a number`);
  if (n < min || n > max) throw new UserError(`${field} must be between ${min} and ${max}`);
  return n;
}

export function oneOf(value, field, options) {
  if (!options.includes(value)) throw new UserError(`${field} must be one of: ${options.join(', ')}`);
  return value;
}

/** Converts 12, 12.5, "12.50", "$1,234.56" to integer cents. */
export function cents(value, field = 'amount') {
  let n = value;
  if (typeof n === 'string') n = Number(n.replace(/[$,\s€£]/g, ''));
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new UserError(`${field} must be a number like 12.50`);
  const c = Math.round(n * 100);
  if (c <= 0) throw new UserError(`${field} must be greater than zero`);
  if (c > 1e12) throw new UserError(`${field} is unrealistically large`);
  return c;
}

export const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;
