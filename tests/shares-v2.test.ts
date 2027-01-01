// Everything the live stock contract does, on the next one.
process.env.TEST_SHARES = '2';
await import('./shares.test');
export {};
