import {vi} from 'vitest';

// Captures every metric batch POST. Decode bodies with Batch.fromBinary.
export const fetch = vi.fn((_url: string, _init?: any) => Promise.resolve({ok: true}));
