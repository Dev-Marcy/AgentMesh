const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const ED25519_PUBLIC_KEY_VERSION = 6 << 3; // 0x30 — the "G" account prefix
const ACCOUNT_ID_PATTERN = /^G[A-Z2-7]{55}$/;

function base32Decode(input: string): Uint8Array | null {
  let buffer = 0;
  let bitsLeft = 0;
  const bytes: number[] = [];
  for (const char of input) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) return null;
    buffer = ((buffer << 5) | index) & 0xffff;
    bitsLeft += 5;
    while (bitsLeft >= 8) {
      bitsLeft -= 8;
      bytes.push((buffer >> bitsLeft) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc & 0xffff;
}

/**
 * Validate a Stellar Testnet public key (StrKey ed25519 account id).
 * Mirrors StrKey.isValidEd25519PublicKey without pulling the SDK into the browser bundle.
 */
export function isValidStellarPublicKey(input: string): boolean {
  if (typeof input !== "string" || !ACCOUNT_ID_PATTERN.test(input)) return false;
  const decoded = base32Decode(input);
  if (!decoded || decoded.length !== 35) return false;
  if (decoded[0] !== ED25519_PUBLIC_KEY_VERSION) return false;
  const payload = decoded.subarray(0, 33);
  const checksum = decoded[33] | (decoded[34] << 8);
  return crc16Xmodem(payload) === checksum;
}
