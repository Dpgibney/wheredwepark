// A one-time pass to the reset-password screen, issued when this app redeems
// the code from a password reset email (handleUrl in app/_layout.tsx).
//
// Any app or web page can open wheredwepark://reset-password. Without the pass,
// someone holding an unlocked phone could use that to set a new password
// without knowing the current one.
let issued = false;

export function issueRecoveryPass() {
  issued = true;
}

/** Whether a pass is waiting, i.e. the reset-password screen is about to open. */
export function hasRecoveryPass(): boolean {
  return issued;
}

/** Uses up the pass: true once per redeemed code. */
export function takeRecoveryPass(): boolean {
  const valid = issued;
  issued = false;
  return valid;
}
