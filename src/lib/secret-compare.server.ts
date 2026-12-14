import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Compara dos secretos en tiempo constante usando resúmenes SHA-256 de longitud fija,
 * evitando fugas por longitud o cortocircuitos en comparaciones `===`.
 */
export function safeSecretEqual(expected: string, provided: string): boolean {
  if (!expected || !provided) return false;
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  return timingSafeEqual(expectedDigest, providedDigest);
}
