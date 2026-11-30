export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const rawSymbol = String(req.query.symbol || '').trim().toUpperCase();
  const clean = rawSymbol.replace(/\.NS$|\.BO$/i, '');
  const prefExchange = String(req.query.exchange || 'AUTO').trim().toUpperCase();

  if (!clean) {
    return res.status(400).json({ error: 'Missing symbol query parameter' });
  }

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept': 'application/json, text/html'
  };

  async function tryYahoo(exchange) {
    const suffix = exchange === 'BSE' ? '.BO' : '.NS';
    const url = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(clean + suffix)}?interval=1d&range=1d`;
    const r = await fetch(url, { headers });
    if (!r.ok) throw new Error('Yahoo HTTP ' + r.status);
    const data = await r.json();
    const meta = data?.chart?.result?.[0]?.meta;
    const price = Number(meta?.regularMarketPrice || meta?.previousClose || 0);
    if (!price || price <= 0) throw new Error('Invalid Yahoo price');
    const prevClose = Number(meta?.chartPreviousClose || meta?.previousClose || 0);
    const dayChangePct = prevClose > 0 ? Number((((price - prevClose) / prevClose) * 100).toFixed(2)) : null;
    return { symbol: clean, exchange, price, prevClose, dayChangePct };
  }

  async function tryGoogleFinance(exchange) {
    const gfExch = exchange === 'BSE' ? 'BOM' : 'NSE';
    const url = `https://www.google.com/finance/quote/${encodeURIComponent(clean)}:${gfExch}`;
    const r = await fetch(url, { headers });
    if (!r.ok) throw new Error('Google Finance HTTP ' + r.status);
    const html = await r.text();
    const m = html.match(/data-last-price="([0-9.]+)"/);
    const price = m ? parseFloat(m[1]) : 0;
    if (!price || price <= 0) throw new Error('Invalid Google Finance price');
    const prevM = html.match(/data-previous-close="([0-9.]+)"/);
    const prevClose = prevM ? parseFloat(prevM[1]) : 0;
    const dayChangePct = prevClose > 0 ? Number((((price - prevClose) / prevClose) * 100).toFixed(2)) : null;
    return { symbol: clean, exchange, price, prevClose, dayChangePct };
  }

  const tasks = prefExchange === 'BSE'
    ? [tryYahoo('BSE'), tryGoogleFinance('BSE')]
    : prefExchange === 'NSE'
      ? [tryYahoo('NSE'), tryGoogleFinance('NSE')]
      : [tryYahoo('NSE'), tryGoogleFinance('NSE'), tryYahoo('BSE'), tryGoogleFinance('BSE')];

  try {
    const quote = await Promise.any(tasks);
    res.setHeader('Cache-Control', 's-maxage=15, stale-while-revalidate=30');
    return res.status(200).json(quote);
  } catch {
    return res.status(404).json({ error: `Quote not found for ${clean}` });
  }
}
