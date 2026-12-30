import {
  arrayBufferToBase64,
  deriveKeyArgon2id,
  generateKeyPair,
  generateSalt,
  wrapPrivateKey,
} from '@/renderer/utils/crypto/crypto';

/** The keys of an account from before the split, as an older app registered it. */
export async function generateRegistrationKeys(password: string) {
  const salt = generateSalt();
  const keyPair = await generateKeyPair();
  const wrapped = await wrapPrivateKey(keyPair.privateKey, await deriveKeyArgon2id(password, salt));
  return {
    ...keyPair,
    wrappedPrivateKey: arrayBufferToBase64(wrapped),
    keyDerivationSalt: arrayBufferToBase64(salt.buffer as ArrayBuffer),
    keyDerivationAlg: 'argon2id' as const,
  };
}
