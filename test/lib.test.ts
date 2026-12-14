import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { hashPin, sha256Hex, verifyPin } from "../src/lib/hash";
import { normalizeShortCode, randomShortCode, randomToken, SHORT_CODE_ALPHABET, TOKEN_PATTERN } from "../src/lib/random";
import { computeDeleteAt, computeNoticeAt } from "../src/lib/retention";
import { seal, unseal } from "../src/lib/sealed";

const DAY = 24 * 60 * 60 * 1000;
const TEST_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

describe("random codes", () => {
  it("token is 22 url-safe chars and unique", () => {
    const set = new Set(Array.from({ length: 2000 }, randomToken));
    expect(set.size).toBe(2000);
    for (const t of set) expect(t).toMatch(TOKEN_PATTERN);
  });

  it("short code uses only unambiguous characters", () => {
    for (let i = 0; i < 500; i++) {
      const code = randomShortCode();
      expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      for (const ch of code.replace("-", "")) expect(SHORT_CODE_ALPHABET).toContain(ch);
      expect(code).not.toMatch(/[01OIL]/);
    }
  });

  it("normalizes staff-typed short codes", () => {
    expect(normalizeShortCode("a7k2 9qxm")).toBe("A7K2-9QXM");
    expect(normalizeShortCode("A7K2-9QXM")).toBe("A7K2-9QXM");
    expect(normalizeShortCode("A7K2-9QX")).toBeNull();
    expect(normalizeShortCode("A7K2-9QX0")).toBeNull();
  });
});

describe("hashing", () => {
  it("sha256 is stable", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("PIN hash verifies only the right PIN and is salted", async () => {
    const a = await hashPin("1234");
    const b = await hashPin("1234");
    expect(a).not.toBe(b);
    expect(a).not.toContain("1234$");
    expect(await verifyPin("1234", a)).toBe(true);
    expect(await verifyPin("1235", a)).toBe(false);
    expect(await verifyPin("1234", "garbage")).toBe(false);
  });
});

describe("sealed personal data", () => {
  it("round-trips and never stores plaintext", async () => {
    const s = await seal("010-1234-5678", TEST_KEY);
    expect(s).not.toContain("1234");
    expect(await unseal(s, TEST_KEY)).toBe("010-1234-5678");
  });

  it("refuses a missing or wrong-size key", async () => {
    await expect(seal("x", "")).rejects.toThrow("DATA_KEY");
    await expect(seal("x", "AAAA")).rejects.toThrow("32바이트");
  });
});

describe("config", () => {
  it("uses decided defaults", () => {
    const cfg = loadConfig({});
    expect(cfg).toMatchObject({
      videoRecommendedSeconds: 180,
      videoMaxSeconds: 300,
      retentionAfterFirstViewDays: 30,
      retentionUnviewedDays: 90,
      deletionNoticeDays: 3,
      optionPriceKrw: null,
      noUploadPolicy: "undecided",
    });
  });

  it("rejects bad values instead of guessing", () => {
    expect(() => loadConfig({ VIDEO_MAX_SECONDS: "5분" })).toThrow();
    expect(() => loadConfig({ VIDEO_MAX_SECONDS: "120", VIDEO_RECOMMENDED_SECONDS: "180" })).toThrow();
    expect(() => loadConfig({ NO_UPLOAD_POLICY: "maybe" })).toThrow();
    expect(loadConfig({ OPTION_PRICE_KRW: "4900" }).optionPriceKrw).toBe(4900);
  });
});

describe("retention", () => {
  const cfg = loadConfig({});
  const shipped = Date.UTC(2026, 11, 1);

  it("not shipped yet: no deletion date", () => {
    expect(computeDeleteAt({ shippedAt: null, firstViewedAt: null }, cfg)).toBeNull();
  });

  it("never played: 90 days after shipping", () => {
    expect(computeDeleteAt({ shippedAt: shipped, firstViewedAt: null }, cfg)).toBe(shipped + 90 * DAY);
  });

  it("played: 30 days after first playback, even if late", () => {
    const viewed = shipped + 80 * DAY;
    expect(computeDeleteAt({ shippedAt: shipped, firstViewedAt: viewed }, cfg)).toBe(viewed + 30 * DAY);
  });

  it("notice goes 3 days before deletion", () => {
    expect(computeNoticeAt(shipped + 30 * DAY, cfg)).toBe(shipped + 27 * DAY);
  });
});

import { maskName, recipientHint, shortAddress } from "../src/lib/invoice";

describe("송장 모양 받는 분 단서", () => {
  it("이름 가운데를 송장처럼 가립니다", () => {
    expect(maskName("김철수")).toBe("김*수");
    expect(maskName("김철")).toBe("김*");
    expect(maskName("남궁민수")).toBe("남**수");
    expect(maskName("A")).toBe("A");
  });
  it("주소는 구·동·아파트 동만, 전화는 가운데까지만 남깁니다", () => {
    expect(shortAddress("경기 용인시 수지구 죽전동 1003-8 현암마을동성2차아파트 206동 608호")).toBe("수지구 죽전동 206동");
    expect(shortAddress("서울특별시 강남구 테헤란로 123 (역삼동)")).toBe("강남구 역삼동");
    expect(shortAddress("경기도 화성시 동탄대로 100")).toBe("화성시 동탄대로");
    expect(recipientHint("010-7280-1234", "경기 용인시 수지구 죽전동 1003-8 206동 608호")).toBe("010-7280 · 수지구 죽전동 206동");
    expect(recipientHint("", "")).toBeNull();
    expect(recipientHint("01012345678", null)).toBe("010-1234");
  });
});
