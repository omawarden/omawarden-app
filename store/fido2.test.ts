import { expect, test } from "nsh/test";
import { createKeyPoller } from "./fido2";

test("FIDO2 coalesces retries and never publishes a previous challenge", async () => {
  const reads: Array<(value: string) => void> = [];
  const results: string[] = [];
  const poller = createKeyPoller(
    () => new Promise(resolve => reads.push(resolve)),
    status => results.push(status),
  );
  const first = poller.check();
  await poller.check();
  poller.reset("stop");
  poller.reset("now");
  poller.reset("now");
  expect(reads.length).toBe(1);
  reads[0]("available");
  await first;
  expect(results).toEqual([]);
  expect(reads.length).toBe(2);
  reads[1]("tool_not_found");
  await Promise.resolve();
  expect(results).toEqual(["tool_not_found"]);
});

test("FIDO2 ignores a late result after hiding and checks again on resume", async () => {
  const statuses: string[] = [];
  let calls = 0;
  const poller = createKeyPoller(
    async () => (++calls === 1 ? "available" : "tool_not_found"),
    status => statuses.push(status),
  );
  const check = poller.check();
  poller.reset("stop");
  await check;
  expect(statuses).toEqual([]);
  poller.reset("now");
  await Promise.resolve();
  expect(statuses).toEqual(["tool_not_found"]);
});

test("FIDO2 waits for the active probe and drops queued checks before an assertion", async () => {
  const reads: Array<(status: string) => void> = [];
  const results: string[] = [];
  const poller = createKeyPoller(
    () => new Promise(resolve => reads.push(resolve)),
    status => results.push(status),
  );
  poller.reset("now");
  poller.reset("now");
  let ready = false;
  const paused = poller.pause().then(() => { ready = true; });
  await Promise.resolve();
  expect(ready).toBe(false);
  reads[0]("available");
  await paused;
  expect(ready).toBe(true);
  expect(reads.length).toBe(1);
  expect(results).toEqual([]);
  poller.reset("now");
  expect(reads.length).toBe(2);
  reads[1]("tool_not_found");
  await Promise.resolve();
  expect(results).toEqual(["tool_not_found"]);
});

test("FIDO2 can proceed with an assertion after a retired probe fails", async () => {
  const results: string[] = [];
  const poller = createKeyPoller(
    async () => { throw new Error("probe failed"); },
    status => results.push(status),
  );
  poller.reset("now");
  await poller.pause();
  expect(results).toEqual([]);
});

test("FIDO2 can retry after a rejected native read", async () => {
  const statuses: string[] = [];
  let calls = 0;
  const poller = createKeyPoller(
    async () => {
      if (++calls === 1) throw new Error("probe failed");
      return "tool_not_found";
    },
    status => statuses.push(status),
  );
  await poller.check();
  await poller.check();
  expect(statuses).toEqual(["other_error", "tool_not_found"]);
});
