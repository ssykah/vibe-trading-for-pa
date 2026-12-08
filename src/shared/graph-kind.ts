import type { EdgeKind, NodeKind } from "./model.js";

export const NODE_KIND: Record<NodeKind, { label: string; color: string; order: number }> = {
  stock: { label: "股票", color: "#E08DA0", order: 0 },
  sector: { label: "板块", color: "#4F7DB0", order: 1 },
  sw: { label: "申万行业", color: "#8AAED3", order: 2 },
  analysis: { label: "影响分析", color: "#D9B36C", order: 3 },
  news: { label: "新闻", color: "#77B394", order: 4 },
  market: { label: "市场", color: "#C47A4A", order: 7 },
  unlock: { label: "解禁压力", color: "#C18F5A", order: 8 },
  index: { label: "指数", color: "#6E8B74", order: 9 },
  event: { label: "事件", color: "#B56B6B", order: 10 },
  valuation: { label: "估值", color: "#B08968", order: 11 },
  rank: { label: "成份排行", color: "#7A8CA8", order: 12 },
};

export const EDGE_KIND: Record<EdgeKind, { label: string }> = {
  constituent: { label: "成份" },
  parent: { label: "上级" },
  map: { label: "映射" },
  belong: { label: "属于" },
  analyze: { label: "分析" },
  cite: { label: "依据" },
  mention: { label: "提及" },
  attach: { label: "附属" },
};

export const UNLIT_COLOR = "#C3CEDA";
