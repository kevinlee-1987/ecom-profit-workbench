import { startMockPdd } from './server.ts';

const port = Number(process.env['MOCK_PDD_PORT'] ?? 3299);
await startMockPdd(port);
process.stdout.write(`mock-pdd listening on ${port}
`);
