// One step of the 5-minute sync that only reports to sync_state when something is wrong
// (claims, offers, gear, ...). F20: these steps used to log failures only, so one old error
// stayed in sync_state.last_error for good and the owner header kept showing
// "<source> sync error" (claims: a PGRST201 from the hour before #19, 12/10).
// Now a good run clears it. No db import here, so the test can pass a fake log.

export type StepLog = {
  fail(source: string, message: string): Promise<void>;
  /** The step worked: clear last_error and mark it synced. */
  ok(source: string): Promise<void>;
};

export async function step(
  out: Record<string, string>, key: string, source: string, run: () => Promise<string>, log: StepLog,
): Promise<void> {
  let result: string;
  try {
    result = await run();
  } catch (e) {
    out[key] = `error: ${(e as Error).message}`;
    await log.fail(source, out[key]);
    return;
  }
  out[key] = result;
  await log.ok(source);
}
