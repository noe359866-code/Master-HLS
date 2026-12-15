import { createHash } from 'node:crypto';

// Separate results obtained under different user credentials without retaining
// a plaintext API key in a long-lived Map key (or in diagnostic output).
export function credentialFingerprint(value) {
  const key = String(value || '');
  return key ? createHash('sha256').update(key).digest('hex') : '';
}
