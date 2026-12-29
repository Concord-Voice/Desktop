// Pure local age evaluation shared between main (SSO age assurance, Desktop#50)
// and renderer (DOB attestation / age claim service, #1624).
// Zero DOM, Node, store, or I/O dependencies. `now` is injected for deterministic tests.
export type AgeSignal =
  | { kind: 'birthdate'; year: number; month: number; day: number } // month 1..12, day 1..31
  | { kind: 'ageBand'; minAge: number } // provider asserts "at least minAge"
  | { kind: 'derived'; validAge: boolean; nsfwAuth: boolean }; // already derived in main

const AGE_THRESHOLD = 16;
const NSFW_THRESHOLD = 18;

function computeAge(year: number, month: number, day: number, now: Date): number {
  let age = now.getUTCFullYear() - year;
  const beforeBirthday =
    now.getUTCMonth() + 1 < month || (now.getUTCMonth() + 1 === month && now.getUTCDate() < day);
  if (beforeBirthday) age -= 1;
  return age;
}

export function evaluateAge(
  signal: AgeSignal,
  now: Date
): { validAge: boolean; nsfwAuth: boolean } {
  if (signal.kind === 'derived') {
    // Invariant: an underage signal can never carry NSFW eligibility.
    return { validAge: signal.validAge, nsfwAuth: signal.validAge && signal.nsfwAuth };
  }
  const age =
    signal.kind === 'birthdate'
      ? computeAge(signal.year, signal.month, signal.day, now)
      : signal.minAge;
  return { validAge: age >= AGE_THRESHOLD, nsfwAuth: age >= NSFW_THRESHOLD };
}
