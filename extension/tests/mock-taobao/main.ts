import { startMockTaobao } from './server.ts';

const port = Number(process.env['MOCK_TAOBAO_PORT'] ?? 3298);
await startMockTaobao(port);
process.stdout.write(`mock-taobao listening on ${port}
`);
