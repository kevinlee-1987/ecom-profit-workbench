import { describe, expect, it } from 'vitest';
import { matchDiagnosisIntent } from '../../../src/diagnosis/intent.js';

describe('体检意图识别（007 T013）', () => {
  it('体检意图', () => {
    for (const t of ['帮我体检', '体检一下', '帮我看看店铺有什么问题', '哪里亏了？', '诊 断', '  检查一下！ ']) expect({ t, v: matchDiagnosisIntent(t) }).toEqual({ t, v: true });
  });
  it('非体检意图；超过 200 字直接判否', () => {
    for (const t of ['昨天卖了多少', '你好', '']) expect({ t, v: matchDiagnosisIntent(t) }).toEqual({ t, v: false });
    expect(matchDiagnosisIntent(`${'啊'.repeat(200)}体检`)).toBe(false);
  });
});
