import { describe, expect, test } from "vite-plus/test";
import { decodeBlob, decodeContent } from "./content.ts";

describe("decodeContent", () => {
  test("the raw media type gives back the file itself", () => {
    expect(decodeContent(".github/okfarm.yml", "version: 1\n")).toBe("version: 1\n");
  });

  test("anything else is an error rather than a repository without a file", () => {
    expect(() => decodeContent(".github/okfarm.yml", { content: "" })).toThrow(/expected the raw/);
  });
});

describe("decodeBlob", () => {
  test("decodes base64, wrapped lines and all", () => {
    expect(decodeBlob("abc", "b246IHB1bGxfcmVxdWVzdAo=", "base64")).toBe("on: pull_request\n");
    expect(decodeBlob("abc", "b246IHB1bGxf\ncmVxdWVzdAo=", "base64")).toBe("on: pull_request\n");
  });

  test("decodes as UTF-8 rather than as bytes", () => {
    // A workflow name is free text, and a mangled one is a mangled check output.
    expect(decodeBlob("abc", "bmFtZTog5ZCN5YmNCg==", "base64")).toBe("name: 名前\n");
  });

  test("passes through a blob GitHub already sent as text", () => {
    expect(decodeBlob("abc", "on: pull_request\n", "utf-8")).toBe("on: pull_request\n");
  });

  test("a blob too large to inline is an error, not an empty workflow", () => {
    expect(() => decodeBlob("abc", "", "none")).toThrow(/unsupported encoding/);
  });
});
