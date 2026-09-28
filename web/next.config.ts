import type { NextConfig } from 'next';

/**
 * web 应用（003 research R13：先只放 API Route Handler，不放页面；005、006 的读接口和页面之后加在这个骨架上）。
 * - server、platform-rules 是工作区中的 TS 源码包，由 Next 转译
 * - 数据库、队列、对象存储等 Node 依赖不打包，运行时直接加载
 */
const nextConfig: NextConfig = {
  transpilePackages: ['@pdd-profit/server', '@pdd-profit/platform-rules'],
  serverExternalPackages: ['@prisma/client', '@prisma/adapter-pg', 'pg', 'bullmq', 'ioredis', '@aws-sdk/client-s3', 'exceljs', 'csv-parse', 'iconv-lite', 'busboy'],
};

export default nextConfig;
