import { fetchCauldronTokens } from './src/grid/cauldronTokenList';
import { fetchPoolSpotPriceText } from './src/grid/cauldronSpotPrice';

const [t] = await fetchCauldronTokens('https://indexer.riften.net/cauldron', { query: process.argv[2] ?? 'PUSD' });
console.log('token', t);
const res = await fetch(`https://bcmr.paytaca.com/api/tokens/${t.category}/`);
console.log('details', res.status, (await res.text()).slice(0, 400));
console.log('pool price', await fetchPoolSpotPriceText(t.category));
process.exit(0);
