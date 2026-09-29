import type { AliasMap, Finding, SubjectRef } from './types.js';

/**
 * 名称代号化（007 T009、research R4、FR-009）：发给模型的内容只有代号（店铺1、商品A、计划1），
 * 没有真实名称、商品 ID、商家编码、SKU 规格；代号表只保存在服务端，用于还原和审计。
 * 发送前再用 scanForLeaks 扫一遍（第二道保险）。
 */
export class AliasError extends Error {
  constructor(readonly alias: string) {
    super(`报告中出现了代号表之外的代号：${alias}`);
    this.name = 'AliasError';
  }
}

/** 0 → A，25 → Z，26 → AA … */
export function letters(i: number): string {
  let n = i + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export const ALIAS_PATTERN = /店铺\d+|商品[A-Z]+|计划\d+/g;

export function buildAliasMap(findings: readonly Finding[], stores: ReadonlyArray<{ id: string; name: string; platformLabel?: string }>): AliasMap {
  const map: AliasMap = { stores: {}, products: {}, plans: {} };
  const storeAlias = new Map<string, string>();
  const productAlias = new Map<string, string>();
  const planAlias = new Map<string, string>();
  const storeName = new Map(stores.map((s) => [s.id, s.name]));
  const storePlatform = new Map(stores.flatMap((s) => (s.platformLabel ? [[s.id, s.platformLabel] as const] : [])));
  const addStore = (id: string, name?: string) => {
    if (storeAlias.has(id)) return;
    const a = `店铺${storeAlias.size + 1}`;
    storeAlias.set(id, a);
    const platformLabel = storePlatform.get(id);
    map.stores[a] = { storeId: id, name: name ?? storeName.get(id) ?? id, ...(platformLabel ? { platformLabel } : {}) };
  };
  const addSubject = (s: SubjectRef) => {
    addStore(s.storeId);
    const k = `${s.storeId}|${s.id}`;
    if (s.kind === 'PRODUCT' && !productAlias.has(k)) {
      const a = `商品${letters(productAlias.size)}`;
      productAlias.set(k, a);
      map.products[a] = { storeId: s.storeId, id: s.id, name: s.name };
    }
    if (s.kind === 'PLAN' && !planAlias.has(k)) {
      const a = `计划${planAlias.size + 1}`;
      planAlias.set(k, a);
      map.plans[a] = { storeId: s.storeId, id: s.id, name: s.name };
    }
  };
  for (const s of stores) addStore(s.id, s.name);
  for (const f of findings) {
    if (f.storeId) addStore(f.storeId);
    f.subjects.forEach(addSubject);
    for (const x of f.facts) if (x.subject) addSubject(x.subject);
  }
  return map;
}

/** 对象 → 代号 */
export function aliasOf(map: AliasMap, s: SubjectRef | { kind: 'STORE'; storeId: string }): string {
  if (s.kind === 'STORE') return Object.entries(map.stores).find(([, v]) => v.storeId === s.storeId)?.[0] ?? '';
  const table = s.kind === 'PRODUCT' ? map.products : map.plans;
  return Object.entries(table).find(([, v]) => v.storeId === s.storeId && v.id === s.id)?.[0] ?? '';
}

export interface AliasedFinding {
  checkId: string;
  category: string;
  severity: string;
  store: string | null;
  /** 009：店铺所在平台（拼多多、淘宝、天猫）；没有店铺或不知道时为 null */
  platform: string | null;
  subjects: string[];
  facts: Array<{ key: string; label: string; text: string }>;
}

/** 发给模型的 Finding：只有代号、Fact 的 key / label / text；OK 和数据不足的项不发送 */
export function toAliased(findings: readonly Finding[], map: AliasMap): AliasedFinding[] {
  return findings
    .filter((f) => f.severity !== 'OK' && f.severity !== 'INSUFFICIENT_DATA')
    .map((f) => {
      const store = f.storeId ? aliasOf(map, { kind: 'STORE', storeId: f.storeId }) : null;
      return {
        checkId: f.checkId,
        category: f.category,
        severity: f.severity,
        store,
        platform: (store && map.stores[store]?.platformLabel) || null,
        subjects: f.subjects.map((s) => aliasOf(map, s)),
        facts: f.facts.map((x) => ({ key: x.key, label: x.subject ? `${aliasOf(map, x.subject)} ${x.label}` : x.label, text: x.text })),
      };
    });
}

/** 发送前的检查：文本中出现任何真实名称或 ID（2 个字以上）即返回命中项 */
export function scanForLeaks(text: string, map: AliasMap): string[] {
  const secrets = new Set<string>();
  for (const v of Object.values(map.stores)) {
    secrets.add(v.name);
    secrets.add(v.storeId);
  }
  for (const v of [...Object.values(map.products), ...Object.values(map.plans)]) {
    secrets.add(v.name);
    secrets.add(v.id);
  }
  // 平台名（拼多多、淘宝、天猫）本来就发给模型（009），名称恰好与平台名相同时不算泄露
  const platformLabels = new Set(Object.values(map.stores).flatMap((v) => (v.platformLabel ? [v.platformLabel] : [])));
  return [...secrets].filter((s) => s.length >= 2 && !/^(店铺\d+|商品[A-Z]+|计划\d+)$/.test(s) && !platformLabels.has(s) && text.includes(s));
}

/** 代号 → 真实名称；遇到代号表之外的代号时报错 */
export function restore(text: string, map: AliasMap): string {
  return text.replace(ALIAS_PATTERN, (a) => {
    const hit = map.stores[a] ?? map.products[a] ?? map.plans[a];
    if (!hit) throw new AliasError(a);
    return hit.name;
  });
}

export const knownAlias = (map: AliasMap, a: string) => a in map.stores || a in map.products || a in map.plans;
