import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { allowedEndpoints, seal, subscriptionId, unseal } from "../src/webhooks.ts";

describe("signed event receivers", () => {
  it("separates people behind the same gateway, installations and callback destinations", () => {
    const key = randomBytes(32).toString("base64");
    const first = { owner: "@avery", space: "work", clientId: "gateway" };
    const url = "https://example.invalid/receiver";
    const id = subscriptionId(key, first, url);
    expect(subscriptionId(key, { ...first }, url)).toBe(id);
    const second = subscriptionId(key, { ...first, owner: "@sam" }, url);
    expect(second).not.toBe(id);
    expect(subscriptionId(key, { ...first, space: "other" }, url)).not.toBe(id);
    expect(subscriptionId(key, { ...first, clientId: "desk" }, url)).not.toBe(id);
    expect(subscriptionId(key, first, url + "2")).not.toBe(id);
    expect(subscriptionId(randomBytes(32).toString("base64"), first, url)).not.toBe(id);
    const delivery = { url, secret: randomBytes(32).toString("base64") };
    const box = seal(key, id, delivery);
    expect(box.includes(url) || box.includes(delivery.secret)).toBe(false);
    expect(unseal(key, id, box).url).toBe(url);
    expect(() => unseal(key, second, box)).toThrow();
  });

  it("requires explicit canonical HTTPS receivers outside a local test", () => {
    const checked = "https://receiver.example.invalid/hook";
    const local = "http://127.0.0.1:4123/receiver";
    const list = [checked, local, checked + "#fragment", "http://example.invalid/"].join(" ");
    expect(allowedEndpoints(list, "https://example.invalid")).toEqual(new Set([checked]));
    expect(allowedEndpoints(list, "http://127.0.0.1:8787")).toEqual(new Set([checked, local]));
  });
});
