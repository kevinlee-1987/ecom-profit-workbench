/**
 * 消息截断（007 T014、contracts/push-and-jobs.md 第 3 节）：按 UTF-8 字节计算，不超过 4,096 字节。
 * 超长时从最后一个编号条目删起，直到加上「…链接」后不超过上限；仍然超长时按字节截断正文（不在多字节字符中间截断）。
 */
export const MAX_BYTES = 4096;
const bytes = (s: string) => Buffer.byteLength(s, 'utf8');

/** 截到不超过 max 字节，不切断多字节字符 */
export function cutBytes(s: string, max: number): string {
  if (bytes(s) <= max) return s;
  let out = '';
  let n = 0;
  for (const ch of s) {
    const b = bytes(ch);
    if (n + b > max) break;
    out += ch;
    n += b;
  }
  return out;
}

export function truncateMarkdown(body: string, link: string, max = MAX_BYTES): string {
  const full = `${body}\n${link}`;
  if (bytes(full) <= max) return full;
  const lines = body.split('\n');
  const withEllipsis = (ls: string[]) => `${ls.join('\n')}\n…${link}`;
  while (bytes(withEllipsis(lines)) > max) {
    const idx = lines.map((l, i) => (/^\d+\. /.test(l) ? i : -1)).filter((i) => i >= 0).at(-1);
    if (idx === undefined) break;
    lines.splice(idx, 1);
  }
  const text = withEllipsis(lines);
  if (bytes(text) <= max) return text;
  const tail = `\n…${link}`;
  return `${cutBytes(lines.join('\n'), max - bytes(tail))}${tail}`;
}
