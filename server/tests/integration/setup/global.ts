import { execSync } from 'node:child_process';

/** 集成测试开始前，把测试库迁移到最新（prisma migrate deploy 只应用已有迁移，不会重置数据库） */
export default function setup(): void {
  const url = process.env.DATABASE_URL_TEST ?? 'postgresql://pdd:pdd@127.0.0.1:55532/pdd_test';
  execSync('npx prisma migrate deploy', { stdio: 'inherit', env: { ...process.env, DATABASE_URL: url } });
}
