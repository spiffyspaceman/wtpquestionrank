// The sign-up throttle (owner decision, 9 Dec 2026; docs/AUDIT_2026-12-09.md, P1). Without it, anyone holding a
// sign-up link could ask about address after address, or make voter after voter.
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_SIGNUPS_PER_DAY, MAX_WRONG_CODES_PER_DAY, network } from "../../src/worker/auth";
import { admin, call, json, mockOutbound, openNewRound, turnstileWill } from "./helpers";

const link = (): Promise<{ id: string; word: string }> => json(admin("/admin/api/join-links", { body: {} }));
const join = (word: string, email: string, ip: string, role: string | null = null) =>
  call("/api/join", { body: { word, email, turnstileToken: "tok", ...(role ? { role } : {}) }, ip });

describe("network", () => {
  it("keeps an IPv4 address and cuts an IPv6 address to its /64, however it is written", () => {
    expect(network("198.51.100.7")).toBe("198.51.100.7");
    expect(network("2001:db8:aa:bb:1:2:3:4")).toBe("2001:db8:aa:bb::/64");
    expect(network("2001:0DB8:00aa:00bb:ffff::1")).toBe("2001:db8:aa:bb::/64");
    expect(network("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(network("2001:db8:aa:bb::")).toBe("2001:db8:aa:bb::/64");
    expect(network("::1")).toBe("0:0:0:0::/64");
    expect(network("::ffff:198.51.100.7")).toBe("0:0:0:0::/64");
    // Not an address: kept as it is, so it still counts, on its own.
    for (const odd of ["unknown", "1::2::3", "2001:db8:zz::1"]) expect(network(odd)).toBe(odd);
  });
});

describe("sign-up throttle", () => {
  beforeEach(() => {
    mockOutbound();
    turnstileWill(true);
  });

  it("counts each new address a network asks about, and stops it at the day's limit; known addresses still get in", async () => {
    const l = await link();
    const ip = "198.51.100.61";
    // One person signing up: the address alone (counted), then the role (counted again), then signed in.
    expect(await (await join(l.word, "first@example.org", ip)).json()).toEqual({ ok: true, needProfile: true });
    expect(await (await join(l.word, "first@example.org", ip, "judge")).json()).toEqual({ ok: true, created: true });
    // Probing more addresses uses up the rest of the day's allowance.
    for (let k = 2; k < MAX_SIGNUPS_PER_DAY; k++) expect((await join(l.word, `probe${k}@example.org`, ip)).status).toBe(200);
    const stop = await join(l.word, "one.more@example.org", ip);
    expect(stop.status).toBe(429);
    expect(await stop.json()).toMatchObject({ error: "too_many_signups" });
    // A completed sign-up is refused too, so no voter is made past the limit.
    expect((await join(l.word, "one.more@example.org", ip, "coach")).status).toBe(429);
    expect(await env.DB.prepare("SELECT 1 FROM voters WHERE email = 'one.more@example.org'").first()).toBeNull();
    // Another network is not affected.
    expect((await join(l.word, "elsewhere@example.org", "198.51.100.62", "coach")).status).toBe(200);
    // Signing in with an address on file goes through the sign-in box, which this count does not touch.
    expect((await call("/api/redeem", { body: { code: "first@example.org", turnstileToken: "tok" }, ip })).status).toBe(200);
  });

  it("a closed link answering a stranger counts, since it tells the asker the address is not on file", async () => {
    const l = await link();
    await admin(`/admin/api/join-links/${l.id}/close`, { body: {} });
    const ip = "198.51.100.63";
    for (let k = 0; k < MAX_SIGNUPS_PER_DAY; k++) expect(await (await join(l.word, `closed${k}@example.org`, ip)).json()).toMatchObject({ error: "link_closed" });
    expect((await join(l.word, "closed.more@example.org", ip)).status).toBe(429);
  });

  it("counts every IPv6 address in one /64 as one network, for sign-ups and for wrong codes", async () => {
    const l = await link();
    // Each probe from a different address in the same /64.
    for (let k = 0; k < MAX_SIGNUPS_PER_DAY; k++) expect((await join(l.word, `six${k}@example.org`, `2001:db8:61:1::${(k + 1).toString(16)}`)).status).toBe(200);
    expect((await join(l.word, "six.more@example.org", "2001:db8:61:1:ffff:ffff:ffff:ffff")).status).toBe(429);
    expect((await join(l.word, "six.other@example.org", "2001:db8:61:2::1")).status).toBe(200);
    // Wrong codes: ten from one /64, then the whole /64 is shut for the day.
    for (let k = 0; k < MAX_WRONG_CODES_PER_DAY; k++)
      expect((await call("/api/redeem", { body: { code: "AAAA-BBBB-CCCC", turnstileToken: "tok" }, ip: `2001:db8:62:1::${k + 1}` })).status).toBe(403);
    expect((await call("/api/redeem", { body: { code: "AAAA-BBBB-CCCC", turnstileToken: "tok" }, ip: "2001:db8:62:1::abcd" })).status).toBe(429);
  });

  it("Study health shows new sign-ups by link and day, as counts only", async () => {
    const l = await link();
    const ip = "198.51.100.64";
    for (const e of ["h1@example.org", "h2@example.org"]) await join(l.word, e, ip, "teacher");
    const round = await openNewRound();
    const r = await admin(`/admin/api/rounds/${round}/health`);
    const text = await r.text();
    expect(text).not.toContain("h1@example.org");
    const h = JSON.parse(text);
    const day = new Date().toISOString().slice(0, 10);
    const mine = h.signups.perLinkDay.filter((x: { day: string; n: number }) => x.day === day);
    expect(mine.reduce((s: number, x: { n: number }) => s + x.n, 0)).toBeGreaterThanOrEqual(2);
    for (const x of h.signups.perLinkDay) expect(Object.keys(x).sort()).toEqual(["day", "link_closed", "link_made", "n", "revoked"]);
  });
});
