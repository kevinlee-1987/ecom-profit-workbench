import { afterAll, describe, expect, it } from 'vitest';
import { changePhone, deleteAccount, listNotifications, markNotificationRead, sendCodeToCurrentPhone, updateNickname } from '../../../src/auth/account.js';
import { requestOtp } from '../../../src/auth/signup.js';
import { resolveSession, resolveSessionUser } from '../../../src/auth/session-resolver.js';
import { notify } from '../../../src/shared/notifications.js';
import { invite } from '../../../src/tenancy/membership.js';
import { closeShared, login, makeAuthEnv, randomIp, randomPhone, resetOtpLimits, type AuthEnv } from './helpers.js';

afterAll(closeShared);

const lastCode = (env: AuthEnv, phone: string) => env.sms.sent.filter((s) => s.phone === phone).at(-1)?.code ?? '';

describe('账号设置（001 T056）', () => {
  it('修改昵称：1–30 个字符', async () => {
    const env = await makeAuthEnv();
    const me = await login(env, randomPhone());
    expect(await updateNickname(env.deps.db, me.user.id, { nickname: ' 老王 ' })).toEqual({ nickname: '老王' });
    await expect(updateNickname(env.deps.db, me.user.id, { nickname: 'x'.repeat(31) })).rejects.toMatchObject({ status: 400 });
  });

  it('更换手机号：新旧号码都要验证，新号码已注册时 409；成功后全部会话失效，可以用新号码登录原账号', async () => {
    const env = await makeAuthEnv();
    const oldPhone = randomPhone();
    const me = await login(env, oldPhone);
    const taken = randomPhone();
    await login(env, taken);

    await resetOtpLimits(env, oldPhone);
    await sendCodeToCurrentPhone(env.deps, me.user.id, randomIp());
    const oldCode = lastCode(env, oldPhone);
    await resetOtpLimits(env, taken);
    await requestOtp(env.deps, { phone: taken, ip: randomIp() });
    await expect(changePhone(env.deps, me.user.id, { oldCode, newPhone: taken, newCode: lastCode(env, taken) })).rejects.toMatchObject({ status: 409, code: 'PHONE_TAKEN' });

    // 旧号码的验证码已在上一步用掉，重新获取
    await resetOtpLimits(env, oldPhone);
    await sendCodeToCurrentPhone(env.deps, me.user.id, randomIp());
    const newPhone = randomPhone();
    await resetOtpLimits(env, newPhone);
    await requestOtp(env.deps, { phone: newPhone, ip: randomIp() });
    await expect(changePhone(env.deps, me.user.id, { oldCode: lastCode(env, oldPhone), newPhone, newCode: '000000' === lastCode(env, newPhone) ? '111111' : '000000' })).rejects.toMatchObject({ status: 401 });

    await resetOtpLimits(env, oldPhone);
    await sendCodeToCurrentPhone(env.deps, me.user.id, randomIp());
    await resetOtpLimits(env, newPhone);
    await requestOtp(env.deps, { phone: newPhone, ip: randomIp() });
    await changePhone(env.deps, me.user.id, { oldCode: lastCode(env, oldPhone), newPhone, newCode: lastCode(env, newPhone) });
    await expect(resolveSession(env.deps.db, me.token)).rejects.toMatchObject({ status: 401 });

    const again = await login(env, newPhone);
    expect(again).toMatchObject({ isNew: false, user: { id: me.user.id, phoneMasked: `${newPhone.slice(0, 3)}****${newPhone.slice(-4)}` } });
    // 旧号码变成了新用户
    expect((await login(env, oldPhone)).isNew).toBe(true);
  });

  it('注销账号：本人是所有者时 409 OWNS_TENANT；普通成员注销后退出租户、会话失效，手机号可以重新注册', async () => {
    const env = await makeAuthEnv();
    const owner = await login(env, randomPhone());
    await expect(deleteAccount(env.deps.db, owner.user.id)).rejects.toMatchObject({ status: 409, code: 'OWNS_TENANT' });

    const memberPhone = randomPhone();
    const tenantId = owner.activeTenantId ?? '';
    await invite(env.deps, await resolveSessionUser(env.deps.db, owner.token), { phone: memberPhone, role: 'VIEWER' });
    const member = await login(env, memberPhone);
    expect(member.tenants.map((t) => t.id)).toEqual([tenantId]);

    await deleteAccount(env.deps.db, member.user.id);
    await expect(resolveSession(env.deps.db, member.token)).rejects.toMatchObject({ status: 401 });
    const rows = await env.deps.db.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "Membership" WHERE "userId" = ${member.user.id}`;
    expect(Number(rows[0]?.n)).toBe(0);
    const u = await env.deps.db.user.findUniqueOrThrow({ where: { id: member.user.id } });
    expect(u).toMatchObject({ status: 'DELETED', phoneEnc: '', phoneMasked: '已注销' });

    const reborn = await login(env, memberPhone);
    expect(reborn.isNew).toBe(true);
    expect(reborn.user.id).not.toBe(member.user.id);
  });

  it('通知：只看当前租户中发给本人或全体的；标记已读；别人的通知返回 404', async () => {
    const env = await makeAuthEnv();
    const a = await login(env, randomPhone());
    const b = await login(env, randomPhone());
    const ta = a.activeTenantId ?? '';
    const tb = b.activeTenantId ?? '';
    await env.deps.db.$transaction(async (tx) => {
      await notify(tx, { tenantId: ta }, { type: 'QUOTA_NEAR_LIMIT', payload: { used: 9, limit: 10 } });
      await notify(tx, { tenantId: ta }, { userId: a.user.id, type: 'SYNC_PAUSED_BY_PLAN', payload: { stores: 1 } });
      await notify(tx, { tenantId: tb }, { userId: b.user.id, type: 'STORE_TRANSFERRED_OUT', payload: { storeName: '店' } });
    });
    const list = await listNotifications(env.deps.db, ta, a.user.id);
    expect(list.items.map((n) => n.type).sort()).toEqual(['QUOTA_NEAR_LIMIT', 'SYNC_PAUSED_BY_PLAN']);
    expect(list.unread).toBe(2);

    const first = list.items[0];
    if (!first) throw new Error('应有通知');
    await markNotificationRead(env.deps.db, ta, a.user.id, first.id);
    expect((await listNotifications(env.deps.db, ta, a.user.id)).unread).toBe(1);

    const bItem = (await listNotifications(env.deps.db, tb, b.user.id)).items[0];
    await expect(markNotificationRead(env.deps.db, ta, a.user.id, bItem?.id ?? '')).rejects.toMatchObject({ status: 404 });
  });
});
