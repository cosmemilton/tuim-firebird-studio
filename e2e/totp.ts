import { createHmac } from 'node:crypto';

// A real authenticator calculates the same six digits from the manual Base32 key.
export function authenticatorCode(key: string, step = 0): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...key.toUpperCase().replace(/[\s=]/g, '')].map(letter => {
    const value = alphabet.indexOf(letter);
    if (value === -1) throw new Error('Chave de configuração inválida.');
    return value.toString(2).padStart(5, '0');
  }).join('');
  const bytes = Buffer.from((bits.match(/.{8}/g) ?? []).map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + step));
  const digest = createHmac('sha1', bytes).update(counter).digest();
  const value = digest.readUInt32BE(digest[digest.length - 1] & 15) & 0x7fffffff;
  return (value % 1_000_000).toString().padStart(6, '0');
}
