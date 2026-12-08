/**
 * 从用户粘贴的文本中提取六位股票代码
 *
 * 只接受独立的六位数字，忽略长数字串中的片段，并按首次出现顺序去重。
 *
 * :param text: 用户输入或粘贴的文本。
 * :return: 六位股票代码数组，没有匹配时返回空数组。
 */
export function extractStockCodes(text: string): string[] {
  const matches = text.match(/(?<!\d)\d{6}(?!\d)/g) ?? [];
  return [...new Set(matches)];
}
