// Test shim for react-native-fetch-api. MetricQueue only needs a `fetch`
// implementation; tests install their own global.fetch to capture requests.
export const fetch = (...args: Parameters<typeof globalThis.fetch>) => globalThis.fetch(...args);
