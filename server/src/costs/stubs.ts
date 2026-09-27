import { registerStub } from '../shared/stubs.js';
import type { MissingCostProvider, MissingCostSku } from './deps.js';

/** 005 missingCostSkus 实现前的替身：返回空清单（004 T045 替换） */
export class EmptyMissingCostProvider implements MissingCostProvider {
  constructor() {
    registerStub('EmptyMissingCostProvider');
  }
  async missingCostSkus(): Promise<MissingCostSku[]> {
    return [];
  }
}
