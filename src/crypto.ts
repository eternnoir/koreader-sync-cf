const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const DERIVED_KEY_BITS = 256;

const encoder = new TextEncoder();

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

async function deriveKeyBytes(authKey: string, salt: Uint8Array): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(authKey),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    DERIVED_KEY_BITS,
  );
  return new Uint8Array(derived);
}

export async function hashAuthKey(
  authKey: string,
  salt?: Uint8Array,
): Promise<{ hash: string; salt: string }> {
  const effectiveSalt = salt ?? crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const derived = await deriveKeyBytes(authKey, effectiveSalt);
  return {
    hash: bytesToHex(derived),
    salt: bytesToHex(effectiveSalt),
  };
}

export async function verifyAuthKey(
  authKey: string,
  storedHashHex: string,
  storedSaltHex: string,
): Promise<boolean> {
  const storedHashBytes = hexToBytes(storedHashHex);
  const storedSaltBytes = hexToBytes(storedSaltHex);
  if (!storedHashBytes || !storedSaltBytes) {
    return false;
  }
  const computedBytes = await deriveKeyBytes(authKey, storedSaltBytes);
  if (computedBytes.byteLength !== storedHashBytes.byteLength) {
    return false;
  }
  return crypto.subtle.timingSafeEqual(computedBytes, storedHashBytes);
}
