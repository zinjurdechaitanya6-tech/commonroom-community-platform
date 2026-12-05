import crypto from 'node:crypto';

function deriveAesKey(encryptionKey: string): Buffer {
  return crypto.createHash('sha256').update(encryptionKey, 'utf8').digest();
}

export function generateWebhookSecret(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function encryptWebhookSecret(
  plaintext: string,
  encryptionKey: string,
): string {
  const key = deriveAesKey(encryptionKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptWebhookSecret(
  ciphertext: string,
  encryptionKey: string,
): string {
  const parts = ciphertext.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted webhook secret format');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const key = deriveAesKey(encryptionKey);
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const data = Buffer.from(dataB64, 'base64url');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return decrypted.toString('utf8');
}

export function signWebhookPayload(
  secret: string,
  timestamp: string,
  deliveryId: string,
  rawBody: string,
): string {
  const signedContent = `${timestamp}.${deliveryId}.${rawBody}`;
  const digest = crypto
    .createHmac('sha256', secret)
    .update(signedContent, 'utf8')
    .digest('hex');
  return `sha256=${digest}`;
}

export function verifyWebhookSignature(
  secret: string,
  timestamp: string,
  deliveryId: string,
  rawBody: string,
  signatureHeader: string,
): boolean {
  const expected = signWebhookPayload(secret, timestamp, deliveryId, rawBody);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(signatureHeader, 'utf8');
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}
