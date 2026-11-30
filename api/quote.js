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

  async function tryYahooChart(exchange) {
    const suffix = exchange === 'BSE' ? '.BO' : '.NS';
    const url = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(clean + suffix)}?interval=1d&range=1y`;
    const r = await fetch(url, { headers });
    if (!r.ok) throw new Error('Yahoo HTTP ' + r.status);
    const data = await r.json();
    const result = data?.chart?.result?.[0];
    const meta = result?.meta;
    const price = Number(meta?.regularMarketPrice || meta?.previousClose || 0);
    if (!price || price <= 0) throw new Error('Invalid Yahoo price');

    const prevClose = Number(meta?.chartPreviousClose || meta?.previousClose || 0);
    const dayChangePct = prevClose > 0 ? Number((((price - prevClose) / prevClose) * 100).toFixed(2)) : null;

    const closes = (result?.indicators?.quote?.[0]?.close || []).filter(v => typeof v === 'number' && v > 0);
    const highs = (result?.indicators?.quote?.[0]?.high || []).filter(v => typeof v === 'number' && v > 0);
    const lows = (result?.indicators?.quote?.[0]?.low || []).filter(v => typeof v === 'number' && v > 0);

    const fiftyTwoWeekHigh = Number(meta?.fiftyTwoWeekHigh || (highs.length ? Math.max(...highs) : price));
    const fiftyTwoWeekLow = Number(meta?.fiftyTwoWeekLow || (lows.length ? Math.min(...lows) : price));

    const dma50 = closes.length >= 20
      ? Number((closes.slice(-50).reduce((a, b) => a + b, 0) / Math.min(50, closes.length)).toFixed(2))
      : null;
    const dma200 = closes.length >= 60
      ? Number((closes.slice(-200).reduce((a, b) => a + b, 0) / Math.min(200, closes.length)).toFixed(2))
      : null;

    // 1-year return % from oldest close in 1y window
    const oneYearReturnPct = closes.length >= 20
      ? Number((((price - closes[0]) / closes[0]) * 100).toFixed(1))
      : null;

    // Optional fundamentals via Yahoo quoteSummary (best-effort, non-blocking)
    let trailingPE = null, roePct = null, revGrowthPct = null, debtToEquity = null, analystTarget = null;
    try {
      const sumUrl = `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(clean + suffix)}?modules=summaryDetail,financialData,defaultKeyStatistics`;
      const sr = await fetch(sumUrl, { headers });
      if (sr.ok) {
        const sJson = await sr.json();
        const res0 = sJson?.quoteSummary?.result?.[0];
        const peRaw = res0?.summaryDetail?.trailingPE?.raw;
        const roeRaw = res0?.financialData?.returnOnEquity?.raw;
        const revRaw = res0?.financialData?.revenueGrowth?.raw;
        const deRaw = res0?.financialData?.debtToEquity?.raw;
        const tgtRaw = res0?.financialData?.targetMeanPrice?.raw;
        if (typeof peRaw === 'number' && peRaw > 0) trailingPE = Number(peRaw.toFixed(1));
        if (typeof roeRaw === 'number') roePct = Number((roeRaw * 100).toFixed(1));
        if (typeof revRaw === 'number') revGrowthPct = Number((revRaw * 100).toFixed(1));
        if (typeof deRaw === 'number') debtToEquity = Number(deRaw.toFixed(1));
        if (typeof tgtRaw === 'number' && tgtRaw > 0) analystTarget = Number(tgtRaw.toFixed(2));
      }
    } catch {}

    return {
      symbol: clean,
      exchange,
      price,
      prevClose,
      dayChangePct,
      fiftyTwoWeekHigh,
      fiftyTwoWeekLow,
      dma50,
      dma200,
      oneYearReturnPct,
      trailingPE,
      roePct,
      revGrowthPct,
      debtToEquity,
      analystTarget
    };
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
    return {
      symbol: clean,
      exchange,
      price,
      prevClose,
      dayChangePct,
      fiftyTwoWeekHigh: null,
      fiftyTwoWeekLow: null,
      dma50: null,
      dma200: null,
      oneYearReturnPct: null,
      trailingPE: null,
      roePct: null,
      revGrowthPct: null,
      debtToEquity: null,
      analystTarget: null
    };
  }

  const tasks = prefExchange === 'BSE'
    ? [tryYahooChart('BSE'), tryGoogleFinance('BSE')]
    : prefExchange === 'NSE'
      ? [tryYahooChart('NSE'), tryGoogleFinance('NSE')]
      : [tryYahooChart('NSE'), tryGoogleFinance('NSE'), tryYahooChart('BSE'), tryGoogleFinance('BSE')];

  try {
    const quote = await Promise.any(tasks);
    res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');
    return res.status(200).json(quote);
  } catch {
    return res.status(404).json({ error: `Quote not found for ${clean}` });
  }
}
