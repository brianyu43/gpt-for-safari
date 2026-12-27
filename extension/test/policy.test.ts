import { describe, expect, it } from "vitest";
import { allowedLink, parseCommand, sensitive } from "../src/background/policy";
import { TOOLS } from "../src/shared/tools";

describe("local tool policy", () => {
  it("exposes exactly four strict tools, all scoped to a numeric tab", () => {
    expect(TOOLS.map(t => t.name)).toEqual(["find", "scroll", "open_link", "fill_draft"]);
    for (const { input_schema: schema } of TOOLS) {
      expect(schema.additionalProperties).toBe(false);
      expect(schema.required).toEqual(Object.keys(schema.properties as object));
      expect(schema.required).toContain("tabId");
    }
  });

  it("does not coerce, accept unrecognized keys, or expose arbitrary navigation", () => {
    const valid = { tabId: 5, ref: "f1", text: "제목" };
    expect(parseCommand("fill_draft", valid)).toEqual({ tabId: 5, command: { name: "fill_draft", ref: "f1", text: "제목" } });
    for (const args of [null, {}, [], { ...valid, submit: false }, { ...valid, profile: "other" },
      { ...valid, ref: "l1" }, { ...valid, text: " " }, { ...valid, text: "a".repeat(2001) },
      { ...valid, text: "\u202Eevil" }, { ...valid, tabId: 1.5 }, { ...valid, tabId: "5" }]) {
      expect(() => parseCommand("fill_draft", args)).toThrow();
    }
    expect(() => parseCommand("scroll", { tabId: 5, direction: "sideways" })).toThrow();
    expect(() => parseCommand("open_link", { tabId: 5, ref: "l7", url: "https://test.com" })).toThrow();
    expect(() => parseCommand("find", { tabId: 5, query: "" })).toThrow();
    for (const name of ["click", "submit", "navigate", "press_key", "upload_file", "toString", "run_command"]) {
      expect(() => parseCommand(name, valid)).toThrow();
    }
  });

  it("only permits ordinary HTTP(S) links", () => {
    expect(allowedLink("https://example.org/docs/page", "문서")).toBe(true);
    for (const raw of ["javascript:alert(1)", "file:///tmp/doc", "https://name:pwd@test.org/",
      "https://test.org/?token=s", "https://test.org/#hash", "https://test.org/%64elete",
      "https://test.org/%2564elete", "https://test.org/logout", "https://test.org/x.zip",
      "https://test.org/" + encodeURIComponent("결제"), "https://test.org/%", "data:text/plain,foo"]) {
      expect(allowedLink(raw, "open"), raw).toBe(false);
    }
    for (const label of ["주문", "Send", "Delete", "결제하기", "지금 구매", "제출하기", "Löschen", "카드 승인"]) {
      expect(allowedLink("https://example.org/go", label), label).toBe(false);
    }
  });
  it("recognizes Korean and English identity and payment hints", () => {
    for (const hint of ["Password", "비밀번호", "cvc", "credit_card", "본인 인증", "송금", "one-time-code", "계좌번호"]) {
      expect(sensitive(hint), hint).toBe(true);
    }
    expect(sensitive("여행 비교 메모")).toBe(false);
  });
});
