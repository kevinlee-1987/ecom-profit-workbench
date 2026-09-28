import { describe, expect, it } from 'vitest';
import { dailyMessage, noticeSyncStale, noticeTransfer, opsAlertMessage, reportMessage, TEST_MESSAGE } from '../../../src/push/templates/index.js';
import { cutBytes, MAX_BYTES, truncateMarkdown } from '../../../src/push/templates/truncate.js';
import { storeListLabel } from '../../../src/push/services/report-push.js';

const bytes = (s: string) => Buffer.byteLength(s, 'utf8');

describe('推送消息模板（007 T014）', () => {
  it('体检报告摘要：最多 3 条（先 HIGH 后 MEDIUM），取说明的第一句，以链接结尾；模板生成时标注', () => {
    const m = reportMessage({
      trigger: 'MANUAL',
      storeLabel: '旗舰店',
      period: { from: '2026-09-20', to: '2026-09-26', hasCompare: true },
      summary: '推广亏损是主要问题。',
      issues: [
        { severity: 'MEDIUM', title: '成本不完整', explanation: '成本覆盖率 90.0%。影响利润。' },
        { severity: 'HIGH', title: '推广计划在亏钱', explanation: '合计约亏 480.00 元；建议调整。' },
        { severity: 'LOW', title: '接近保本', explanation: '…' },
        { severity: 'MEDIUM', title: '退款率上升', explanation: '退款率 8.0%' },
      ],
      template: true,
      url: 'https://app.example.com/diagnosis/r1',
    });
    expect(m).toBe(
      [
        '**AI 体检：旗舰店（模板生成）**',
        '> 统计期 2026-09-20～2026-09-26，对比上期',
        '推广亏损是主要问题。',
        '**需要优先处理**',
        '1. 推广计划在亏钱：合计约亏 480.00 元；',
        '2. 成本不完整：成本覆盖率 90.0%。',
        '3. 退款率上升：退款率 8.0%',
        '[查看完整报告](https://app.example.com/diagnosis/r1)',
      ].join('\n'),
    );
  });

  it('每日摘要、系统通知、测试消息、运营告警', () => {
    const d = dailyMessage({
      date: '2026-09-26',
      incomplete: '订单数据超过 24 小时未同步',
      income: '18000',
      combinedProfit: '1620',
      margin: '0.09',
      lossPlanCount: 2,
      estimatedLoss: '480',
      todos: ['成本覆盖率不足'],
      stores: [
        { name: '旗舰店', income: '9000', combinedProfit: '810' },
        { name: '二店', income: '9000', combinedProfit: '810' },
      ],
      url: 'https://app.example.com/dashboard/overview?preset=yesterday',
    });
    expect(d.split('\n').slice(0, 4)).toEqual(['**昨日经营摘要 2026-09-26**', '数据可能不完整：订单数据超过 24 小时未同步', '销售额 18,000.00 元｜综合利润 1,620.00 元（利润率 9.0%）', '亏钱计划 2 个，估算亏损 480.00 元']);
    expect(noticeTransfer('旗舰店', '2026-09-27T02:00:00Z')).toBe('店铺 旗舰店 已被转移到其他账号（2026-09-27 10:00）。如非本人操作，请联系客服。');
    expect(noticeSyncStale('旗舰店', '订单报表', null, '拼多多')).toContain('上次成功：从未成功');
    // 009：按店铺的平台提示登录哪个后台
    expect(noticeSyncStale('天猫旗舰店', '订单报表', null, '天猫')).toContain('请检查插件和天猫后台登录状态');
    expect(noticeSyncStale('天猫旗舰店', '订单报表', null, '天猫')).not.toContain('拼多多');
    expect(TEST_MESSAGE).toContain('已连通');
    expect(opsAlertMessage({ code: 'FORMAT_MISMATCH', reportKind: 'ORDER', fields: ['订单号'], storeCount: 3, count: 10, firstAt: '2026-09-27T01:00:00Z', lastAt: '2026-09-27T01:20:00Z' })).toBe(
      '**[FORMAT_MISMATCH] ORDER**\n字段：订单号｜受影响店铺 3 家｜累计 10 次\n首次 2026-09-27 09:00，最近 2026-09-27 09:20',
    );
  });

  it('截断：按 UTF-8 字节 ≤ 4096；从最后一个编号条目删起，结尾保留链接；不在多字节字符中间截断', () => {
    const link = '[查看完整报告](https://app.example.com/diagnosis/r1)';
    const items = Array.from({ length: 40 }, (_, i) => `${i + 1}. ${'问题说明'.repeat(10)}`);
    const out = truncateMarkdown(['**AI 体检**', '总体判断', ...items].join('\n'), link);
    expect(bytes(out)).toBeLessThanOrEqual(MAX_BYTES);
    expect(out.endsWith(`\n…${link}`)).toBe(true);
    expect(out).toContain('1. 问题说明');
    expect(out).not.toContain('40. ');
    // 没有编号条目时按字节截断正文
    const long = truncateMarkdown('中'.repeat(3000), link);
    expect(bytes(long)).toBeLessThanOrEqual(MAX_BYTES);
    expect(long.includes('�')).toBe(false);
    expect(cutBytes('中文', 4)).toBe('中');
    expect(truncateMarkdown('短消息', link)).toBe(`短消息\n${link}`);
  });

  it('体检报告的店铺范围：列出店名，超过 3 家写「等 N 家」', () => {
    expect(storeListLabel(['旗舰店'])).toBe('旗舰店');
    expect(storeListLabel(['A店', 'B店'])).toBe('A店、B店');
    expect(storeListLabel(['A', 'B', 'C', 'D', 'E'])).toBe('A、B、C 等 5 家');
  });
});
