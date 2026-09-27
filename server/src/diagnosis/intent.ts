/**
 * 体检意图识别（007 T013、research R9）：不调用模型，关键词匹配。
 * 去掉空白和标点后，含「体检」「诊断」「检查一下」「有什么问题」「帮我看看」「哪里亏」任一即为体检意图；超过 200 字直接判为否。
 */
const KEYWORDS = ['体检', '诊断', '检查一下', '有什么问题', '帮我看看', '哪里亏'];
export const NOT_DIAGNOSIS_REPLY = '问数助手将在后续版本提供，目前支持一键体检';

export function matchDiagnosisIntent(text: string): boolean {
  if (text.length > 200) return false;
  const s = text.replace(/[\s\p{P}\p{S}]/gu, '');
  return KEYWORDS.some((k) => s.includes(k));
}
