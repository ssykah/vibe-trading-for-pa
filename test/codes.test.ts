import { describe, expect, it } from "vitest";
import { extractStockCodes } from "../src/shared/codes.js";

describe("extractStockCodes", () => {
  it("从混合文本提取六位代码并去重", () => {
    expect(extractStockCodes("中芯国际 688981.SH，宁德时代 300750；688981")).toEqual(["688981", "300750"]);
  });

  it("忽略长数字串中的片段", () => {
    expect(extractStockCodes("1234567 12345 000001")).toEqual(["000001"]);
  });

  it("没有代码时返回空数组", () => {
    expect(extractStockCodes("中芯国际、宁德时代")).toEqual([]);
  });
});
