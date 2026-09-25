// Biometric app lock for the mobile worker app (Worker design → login → PIN → biometric).
//
// What it is: a device-local lock. After the app has been in the background, the worker unlocks with
// the phone's own biometric (Face ID / fingerprint, via WebAuthn with user verification) or their
// PIN. What it is NOT: a way to sign in — the PIN still signs in and issues the session; the
// biometric only guards a session that is already on this phone, the way banking apps do.
const KEY = "pc_worker_biometric";
const LAST_ACTIVE = "pc_worker_last_active";
export const LOCK_AFTER_MS = 5 * 60 * 1000;

interface Stored { credentialId: string; employeeId: string }

const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function biometricSupported(): boolean {
  return typeof window !== "undefined" && !!window.PublicKeyCredential && !!navigator.credentials;
}

export async function platformAuthenticatorAvailable(): Promise<boolean> {
  if (!biometricSupported()) return false;
  try { return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { return false; }
}

export function biometricEnrolled(employeeId: string): boolean {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as Stored | null;
    return !!s && s.employeeId === employeeId;
  } catch { return false; }
}

export async function enrolBiometric(employeeId: string, displayName: string): Promise<void> {
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: "ProtectorCare" },
      user: { id: new TextEncoder().encode(employeeId), name: displayName, displayName },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" },
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("Biometric setup was cancelled.");
  localStorage.setItem(KEY, JSON.stringify({ credentialId: b64(cred.rawId), employeeId } satisfies Stored));
}

export async function verifyBiometric(): Promise<boolean> {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as Stored | null;
    if (!s) return false;
    const got = await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        allowCredentials: [{ type: "public-key", id: unb64(s.credentialId) }],
        userVerification: "required",
        timeout: 60_000,
      },
    });
    return !!got;
  } catch { return false; }
}

export function disableBiometric() {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}

export function markActive(now = Date.now()) {
  try { localStorage.setItem(LAST_ACTIVE, String(now)); } catch { /* ignore */ }
}

/** Locked when biometric is on and the app has been idle longer than LOCK_AFTER_MS. */
export function shouldLock(employeeId: string, now = Date.now()): boolean {
  if (!biometricEnrolled(employeeId)) return false;
  try {
    const last = Number(localStorage.getItem(LAST_ACTIVE) ?? "0");
    return !last || now - last > LOCK_AFTER_MS;
  } catch { return false; }
}
