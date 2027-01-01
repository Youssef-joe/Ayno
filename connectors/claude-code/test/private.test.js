import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.MY_SERVICE_TOKEN = 'plain-looking-value';
const { brief, bytes, clean, redact } = await import('../private.js');

test('removes secrets it recognises', () => {
  const secrets = {
    'key sk-ant-api03-abcdefghijklmnop1234': 'abcdefghijklmnop',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789': 'abcdefghij',
    'pk_live_abcdefghijklmnop1234': 'abcdefghijklmnop',
    'rk_live_abcdefghijklmnop1234': 'abcdefghijklmnop',
    'gho_abcdefghijklmnopqrstuvwxyz0123456789': 'abcdefghij',
    'ghu_abcdefghijklmnopqrstuvwxyz0123456789': 'abcdefghij',
    'ghs_abcdefghijklmnopqrstuvwxyz0123456789': 'abcdefghij',
    'ghr_abcdefghijklmnopqrstuvwxyz0123456789': 'abcdefghij',
    'github_pat_11ABCDEFG0_abcdefghijklmnop': 'abcdefghijklmnop',
    'glpat-abcdefghij0123456789': 'abcdefghij',
    'npm_abcdefghijklmnopqrstuvwxyz0123456789': 'abcdefghij',
    'hf_abcdefghijklmnopqrstuvwxyz0123456789': 'abcdefghij',
    'xoxb-1234567890-abcdefghij': 'abcdefghij',
    'whsec_abcdefghijklmnopqrstuvwxyz': 'abcdefghij',
    'AKIAIOSFODNN7EXAMPLE': 'IOSFODNN7',
    'ASIAIOSFODNN7EXAMPLE': 'IOSFODNN7',
    'AIzaSyDabcdefghijklmnopqrstuvwxyz0123': 'abcdefghijklmnop',
    'curl -H "Authorization: Bearer abc.def-12345"': 'abc.def',
    'postgres://me:hunter22@db/app': 'hunter22',
    'curl -u me:hunter22 example.com': 'hunter22',
    'mysql --password hunter22': 'hunter22',
    'export DB_PASSWORD=hunter22': 'hunter22',
    '{"api_key": "hunter22"}': 'hunter22',
    '{\\"api_key\\": \\"hunter22\\"}': 'hunter22',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIhunter22\n-----END RSA PRIVATE KEY-----': 'MII',
    '-----BEGIN PRIVATE KEY-----\nMIIhunter22\n-----END PRIVATE KEY-----': 'MII',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefgh': 'eyJ',
    'it said plain-looking-value.': 'plain-looking',
  };
  for (const [text, secret] of Object.entries(secrets)) {
    assert.ok(!redact(text).includes(secret), text);
    assert.match(redact(text), /\[removed\]/, text);
  }
});

test('leaves ordinary text alone', () => {
  for (const text of ['npm test -- --grep login', 'git push origin main', 'The token expired, so I asked for a new one.', 'echo $API_TOKEN', 'const token = getToken()', 'http://localhost:4000/apps']) {
    assert.equal(redact(text), text);
  }
});

test('keeps events within the size limit and says so', () => {
  const data = clean({ text: '😀"\n'.repeat(20_000), name: 'review-1', empty: '', none: undefined });
  assert.ok(bytes(data) <= 16_000);
  assert.equal(data.truncated, true);
  assert.deepEqual(Object.keys(data), ['text', 'name', 'truncated']);
  assert.ok(data.text.isWellFormed());
  assert.equal(clean({ text: 'short' }).truncated, undefined);
});

test('a long unbroken text does not slow it down', () => {
  const began = Date.now();
  for (const piece of ['a', 'token', 'sk-', ' ', '-u ', 'eyJ', '://']) redact(piece.repeat(40_000));
  assert.ok(Date.now() - began < 2_000);
});

test('summaries are one short line', () => {
  assert.equal(brief('a\n b'), 'a b');
  assert.equal(brief('x'.repeat(500)).length, 120);
});
