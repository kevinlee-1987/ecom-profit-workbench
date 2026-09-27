/**
 * 结构化日志：一行一个 JSON。调用方只传入白名单内的字段，不记录任何报表单元格内容（003 US5、宪章原则 I）。
 * 测试中可以替换 sink 来捕获日志。
 */
export type LogFields = Record<string, string | number | boolean | null | undefined | string[]>;
export type LogSink = (line: string) => void;

let sink: LogSink = (line) => process.stdout.write(`${line}\n`);

export function setLogSink(s: LogSink): () => void {
  const prev = sink;
  sink = s;
  return () => {
    sink = prev;
  };
}

export function log(level: 'info' | 'warn' | 'error', msg: string, fields: LogFields = {}): void {
  sink(JSON.stringify({ level, msg, at: new Date().toISOString(), ...fields }));
}
