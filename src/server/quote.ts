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
