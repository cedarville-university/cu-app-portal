// Only repeat observations. A successful write can take several seconds to
// reach the replica serving GETs. A thrown error (including lost lease) stops polling.
export async function waitForGraphReadback(
  observed: () => Promise<boolean>,
  assertCurrent: () => Promise<void>,
  deadline: number,
) {
  if (await observed()) return true;
  for (const delay of [500, 1500, 3000, 5000, 5000, 5000, 5000, 5000]) {
    if (Date.now() + delay >= deadline) break;
    await new Promise<void>((resolve) => setTimeout(resolve, delay));
    await assertCurrent();
    if (Date.now() >= deadline) break;
    if (await observed()) return true;
  }
  return false;
}
