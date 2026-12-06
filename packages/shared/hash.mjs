import { createHash } from 'node:crypto';

/** Canonical JSON: stable key order so hashes are reproducible. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Hash of a decision record (record must not contain its own hash field). */
export function decisionHash(record) {
  return sha256Hex(canonicalJson(record));
}
