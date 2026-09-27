import type { StoreCheckInput, SubjectRef } from '../types.js';

export const storeRef = (s: Pick<StoreCheckInput, 'storeId' | 'storeName'>): SubjectRef => ({ kind: 'STORE', storeId: s.storeId, id: s.storeId, name: s.storeName });
export const productRef = (s: Pick<StoreCheckInput, 'storeId'>, p: { productId: string; name: string }): SubjectRef => ({ kind: 'PRODUCT', storeId: s.storeId, id: p.productId, name: p.name });
export const planRef = (s: Pick<StoreCheckInput, 'storeId'>, p: { planId: string; name: string }): SubjectRef => ({ kind: 'PLAN', storeId: s.storeId, id: p.planId, name: p.name });
