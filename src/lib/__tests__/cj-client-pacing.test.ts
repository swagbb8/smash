import { describe, expect, it } from "vitest";
import { CJClient } from "../supplier/cj/client";

const tokenBody = JSON.stringify({ code: 200, result: true, data: { accessToken: "T", accessTokenExpiryDate: "2099-01-01T00:00:00Z", refreshToken: "R", refreshTokenExpiryDate: "2099-01-01T00:00:00Z" } });
const okBody = JSON.stringify({ code: 200, result: true, data: { ok: true } });

function harness(replies: number[]) {
  let clock = 0;
  const calls: { path: string; at: number }[] = [];
  const sleeps: number[] = [];
  const fetchImpl = async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname;
    calls.push({ path, at: clock });
    if (path.endsWith("getAccessToken")) return new Response(tokenBody, { status: 200 });
    const status = replies.shift() ?? 200;
    return new Response(status === 200 ? okBody : "{}", { status });
  };
  const client = new CJClient({
    apiKey: "k", fetchImpl: fetchImpl as never, now: () => clock,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
  });
  return { client, calls, sleeps };
}

describe("CJ client pacing", () => {
  it("backs off and retries when CJ answers 429, then succeeds", async () => {
    const h = harness([429, 429, 200]);
    const r = await h.client.get<{ ok: boolean }>("/v1/product/listV2");
    expect(r.data).toEqual({ ok: true });
    expect(h.sleeps.filter((ms) => ms >= 2000)).toEqual([2000, 4000]);
  });

  it("gives up after three retries with a retryable error", async () => {
    const h = harness([429, 429, 429, 429]);
    await expect(h.client.get("/v1/product/listV2")).rejects.toMatchObject({ message: "CJ rate limit reached", retryable: true });
  });

  it("spaces concurrent calls instead of firing them together", async () => {
    const h = harness([200, 200, 200]);
    await Promise.all([h.client.get("/a"), h.client.get("/b"), h.client.get("/c")]);
    const times = h.calls.filter((c) => !c.path.endsWith("getAccessToken")).map((c) => c.at);
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(1000);
  });
});
