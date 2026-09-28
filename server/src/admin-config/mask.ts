/** 模型密钥的脱敏展示（008 spec Assumptions）：首尾各 4 位；少于 12 位时只显示「已设置」 */
export function maskSecret(secret: string): string {
  const s = secret.trim();
  return s.length < 12 ? '已设置' : `${s.slice(0, 4)}****${s.slice(-4)}`;
}
