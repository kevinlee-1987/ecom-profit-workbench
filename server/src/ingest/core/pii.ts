import { mergePii, scanPii, type PiiResult } from '@pdd-profit/platform-rules';

const CHUNK = 1000;

/**
 * 服务端的个人信息检查（宪章原则 I，003 research R5）：只负责把流式读取的行按块交给共享规则包的 scanPii，
 * 不自己实现检测逻辑（009 contracts/platform-rules.md、002 contracts/pdd-rules.md 约束 3）。
 * 找不到表头时，调用方传入空表头，并把前 20 行一起放进 rows，所有列都按非 ID 列做内容检测。
 * @param extraHeaders 找不到表头时，前 20 行中的每一行都当作可能的表头做列名黑名单检查
 */
export async function scanPiiStream(
  rows: AsyncIterable<string[]>,
  header: readonly string[],
  idColumnIdx: ReadonlySet<number>,
  extraHeaders: readonly string[][] = [],
): Promise<PiiResult> {
  let result: PiiResult = scanPii(header, [], idColumnIdx);
  for (const h of extraHeaders) result = mergePii(result, scanPii(h, [], new Set()));

  let chunk: string[][] = [];
  for await (const row of rows) {
    chunk.push(row);
    if (chunk.length >= CHUNK) {
      result = mergePii(result, scanPii(header, chunk, idColumnIdx));
      chunk = [];
    }
  }
  if (chunk.length > 0) result = mergePii(result, scanPii(header, chunk, idColumnIdx));
  return result;
}
