import assert from 'node:assert/strict';
import { withDetails } from '../src/engine/tokenDetails';

const category = 'a'.repeat(64);
const html = () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
let listed: object[] = [];
globalThis.fetch = (async (url: string) => String(url).includes('bcmr') ? html() : Response.json(listed)) as typeof fetch;

assert.equal((await withDetails({ category, name: 'RES', decimals: 2 }, 'http://x')).decimals, 2);
listed = [{ token_id: category, symbol: 'RES', decimals: 4 }];
assert.equal((await withDetails({ category, name: 'RES' }, 'http://x')).decimals, 4);
listed = [];
await assert.rejects(withDetails({ category, name: 'RES' }, 'http://x'), /no decimals/);
console.log('token details ok');
