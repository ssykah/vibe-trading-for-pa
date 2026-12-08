import type { AppConfig } from "./config.js";
import type { FtshareClient } from "./source/ftshare.js";
import { asStockCode, type Candle, type StockCode } from "../shared/model.js";

interface CacheEntry<V> {
  at: number;
  value: V;
}

/**
 * 按键和存活时间缓存批量读取结果
 *
 * 每次调用只把缺失或过期键组成一批交给 loader。loader 未返回的键不写入缓存。
 */
export class TypedCache<K, V> {
  private readonly cache = new Map<K, CacheEntry<V>>();

  constructor(
    private readonly loader: (keys: K[]) => Promise<Map<K, V>>,
    private readonly ttlMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /**
   * 读取一组键，合并新鲜缓存与一次批量加载结果
   *
   * :param keys: 待读取的缓存键，重复键只加载一次。
   * :return: 按输入键首次出现顺序排列的映射，不包含 loader 未返回的键。
   * :raises Error: loader 抛出的错误原样向上传递，本次加载结果不写入缓存。
   */
  async get(keys: K[]): Promise<Map<K, V>> {
    const values = new Map<K, V>();
    const missing: K[] = [];
    const missingSet = new Set<K>();
    const readAt = this.now();
    for (const key of keys) {
      const hit = this.cache.get(key);
      if (hit && readAt - hit.at < this.ttlMs) {
        values.set(key, hit.value);
      } else if (!missingSet.has(key)) {
        missing.push(key);
        missingSet.add(key);
      }
    }
    if (missing.length > 0) {
      const loaded = await this.loader(missing);
      const loadedAt = this.now();
      for (const key of missing) {
        if (!loaded.has(key)) {
          continue;
        }
        const value = loaded.get(key) as V;
        this.cache.set(key, { at: loadedAt, value });
        values.set(key, value);
      }
    }
    const ordered = new Map<K, V>();
    for (const key of keys) {
      if (values.has(key)) {
        ordered.set(key, values.get(key) as V);
      }
    }
    return ordered;
  }
}

/**
 * 按股票代码和根数缓存日 K
 *
 * 一次调用里未命中的代码合并成一次批量请求。上游失败不写入缓存。
 */
export class QuoteCache {
  private readonly cache: TypedCache<string, Candle[]>;

  constructor(
    ftshare: FtshareClient,
    config: AppConfig,
    now: () => number = () => Date.now(),
  ) {
    this.cache = new TypedCache(async (keys) => {
      const first = keys[0];
      if (first === undefined) {
        return new Map<string, Candle[]>();
      }
      const day = Number(first.slice(first.lastIndexOf("|") + 1));
      const codeList = keys.map((key) => asStockCode(key.slice(0, key.lastIndexOf("|"))));
      const loaded = await ftshare.listCandle(codeList, day);
      const grouped = new Map<StockCode, Candle[]>();
      for (const row of loaded) {
        const list = grouped.get(row.symbol) ?? [];
        list.push(row);
        grouped.set(row.symbol, list);
      }
      return new Map(keys.map((key, index) => {
        const code = codeList[index];
        return [key, code === undefined ? [] : grouped.get(code) ?? []];
      }));
    }, config.quote.cacheSecond * 1000, now);
  }

  /**
   * 读取日 K，优先使用缓存
   *
   * :param codeList: 股票代码。
   * :param day: 根数。
   * :return: 按代码顺序拼接的日 K。
   * :raises Error: 上游请求失败时抛出。
   */
  async candle(codeList: StockCode[], day: number): Promise<Candle[]> {
    const keys = codeList.map((code) => `${code}|${day}`);
    const cached = await this.cache.get(keys);
    const result: Candle[] = [];
    for (const key of keys) {
      result.push(...cached.get(key) ?? []);
    }
    return result;
  }
}

/**
 * 合并指数历史日 K 与实时日 K
 *
 * 同一交易日由实时记录替换，结果按日期升序排列。实时记录缺少涨跌幅时，
 * 使用前一交易日收盘价计算；没有前一交易日时保留上游提供的涨跌幅。
 *
 * :param history: 快照中按日期升序排列的历史日 K。
 * :param realtime: 当前交易日的实时日 K，通常最多一条。
 * :return: 合并后的新数组，不修改输入数组。
 *
 * Sample 输入：``history=[{time: '2026-12-07', close: 100}], realtime=[{time: '2026-12-08', close: 102, changePct: null}]``
 * Sample 输出：``[{time: '2026-12-07', close: 100}, {time: '2026-12-08', close: 102, changePct: 2}]``
 */
export function mergeIndexCandle(history: Candle[], realtime: Candle[]): Candle[] {
  const byTime = new Map<string, Candle>();
  for (const row of [...history, ...realtime]) {
    const previous = byTime.get(row.time);
    byTime.set(row.time, {
      ...row,
      changePct: row.changePct ?? previous?.changePct ?? null,
    });
  }
  const ordered = [...byTime.values()].sort((left, right) => left.time.localeCompare(right.time));
  let previousClose: number | null = null;
  return ordered.map((row) => {
    const changePct = previousClose === null || previousClose === 0
      ? row.changePct
      : Math.round((row.close - previousClose) / previousClose * 10000) / 100;
    previousClose = row.close;
    return { ...row, changePct };
  });
}

/**
 * 按需读取指数日 K，实时请求失败时读取历史日 K
 *
 * 实时请求成功时使用快照历史补齐此前交易日。实时请求失败时重新调用历史接口，
 * 历史接口的错误继续向上抛出，避免把连续上游故障伪装成正常行情。
 *
 * :param ftshare: FTShare 客户端。
 * :param code: 带市场后缀的指数代码。
 * :param history: 当前快照中的指数历史日 K。
 * :param day: 历史回退最多返回的日 K 根数。
 * :param now: 当前毫秒时间戳读取函数，默认使用 Date.now。
 * :return: 按交易日升序排列的指数日 K。
 * :raises Error: 历史日 K 请求或解析失败时抛出。
 *
 * Sample 输入：``code='000300.SH', history=[], day=60``
 * Sample 输出：``[{symbol: '000300.SH', time: '2026-12-08', open: 4561.9861, close: 4625.0862}]``
 */
export async function loadIndexCandle(
  ftshare: FtshareClient,
  code: string,
  history: Candle[],
  day: number,
  now: () => number = () => Date.now(),
): Promise<Candle[]> {
  let realtime: Candle[];
  try {
    const loaded = await ftshare.getIndexRealtimeCandles([code]);
    realtime = loaded.get(code) ?? [];
  } catch (cause) {
    console.warn(`指数 ${code} 实时日 K 请求失败，改用历史日 K`, cause);
    const until = now();
    const since = until - day * 3 * 86400000;
    const fallback = await ftshare.getIndexCandles([code], since, until, day);
    return fallback.get(code) ?? [];
  }
  return mergeIndexCandle(history, realtime);
}
