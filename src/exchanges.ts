/**
 * Exchange auto-detection for common tickers.
 *
 * Maps ticker symbols to their primary exchange **as recognized by Google Finance**.
 * Note: Google Finance's exchange assignment may differ from the actual listing exchange.
 * For example, QQQ is listed on NASDAQ in Google Finance, not NYSEARCA.
 *
 * The map is a first guess, not a promise: quote() and batchQuote() try the
 * mapped exchange first and, when it has no data, fall back through
 * FALLBACK_EXCHANGES like an unmapped ticker. Only an explicit exchange
 * ({symbol, exchange} or SYM:EXCH) never falls back.
 *
 * Every entry was checked against Google's listings on 2026-11-30 (one
 * resolve()-style gCvqoe request per 40 symbols): wrong exchanges were moved,
 * and symbols Google no longer lists (delisted, acquired or renamed, e.g.
 * SQ -> XYZ, BK -> BNY) were removed.
 */

// ---------- NASDAQ (as listed on Google Finance) ----------
const NASDAQ_TICKERS = new Set([
  // Mega-cap tech
  "AAPL", "MSFT", "AMZN", "GOOGL", "GOOG", "META", "NVDA", "TSLA", "AVGO", "COST",
  "NFLX", "AMD", "ADBE", "QCOM", "INTC", "CSCO", "TXN", "INTU", "AMAT", "ISRG",
  "BKNG", "LRCX", "ADI", "REGN", "VRTX", "KLAC", "PANW", "SNPS", "CDNS", "MRVL",
  "ASML", "FTNT", "MNST", "NXPI", "MELI", "ORLY", "CTAS", "KDP", "ADP", "PCAR",
  "CHTR", "CPRT", "MCHP", "ODFL", "AEP", "ROST", "PAYX", "DXCM", "FAST",
  "EXC", "VRSK", "CTSH", "GEHC", "XEL", "IDXX", "ILMN", "ON", "FANG",
  "CDW", "TTWO", "DLTR", "MDB", "TEAM", "LCID", "RIVN",
  "ZS", "DDOG", "CRWD", "WDAY", "OKTA", "ZM", "DOCU",
  "PYPL", "ABNB", "COIN", "HOOD", "DASH", "TTD",
  "PLTR", "SOFI", "AFRM", "DKNG", "LYFT",
  "GRAB", "SHOP", "LULU", "SBUX", "PEP", "MDLZ", "SIRI",
  "CMCSA", "TMUS", "GILD", "AMGN", "BIIB", "MRNA", "BNTX", "JD", "PDD",
  "BIDU", "NTES", "LI", "BILI", "TCOM", "FUTU",
  "MSTR", "SMCI", "ARM", "APP", "CELH", "DUOL", "GLBE", "GGAL",
  "CART", "IBKR", "LPLA", "EWBC", "HBAN", "NTRS",
  "CINF", "ERIE", "CBSH", "COLB", "SBCF", "FFIN",
  // ETFs that Google Finance lists under NASDAQ
  "QQQ", "TQQQ", "SQQQ", "BND", "TLT", "SMH", "SOXX", "IBB", "BOTZ", "ICLN",
  "IBIT", "ETHA",
  // Moved from NYSE / NYSEARCA: Google lists these on NASDAQ (checked 2026-11-30)
  "WMT", "HON", "EQIX", "CME", "NDAQ", "CPB", "GM", "CSX", "UAL", "AAL",
  "CG", "CEG",
  "DVY", "MCHI", "IEF", "SHY", "VCIT", "VCSH", "VGSH", "VGIT", "VGLT", "EMB",
  "BNDX", "PDBC", "COMT", "VNQI", "BRRR", "SKYY", "CLOU", "WCLD", "BUG", "QCLN",
]);

// ---------- NYSE (as listed on Google Finance) ----------
const NYSE_TICKERS = new Set([
  // Mega-cap
  "BRK.A", "BRK.B", "JPM", "V", "MA", "UNH", "JNJ", "PG", "HD",
  "XOM", "CVX", "BAC", "ABBV", "LLY", "MRK", "PFE", "TMO", "ABT", "DHR",
  "DIS", "VZ", "T", "CRM", "ACN", "IBM", "GE", "RTX", "UNP",
  "CAT", "DE", "BA", "LMT", "GD", "NOC", "MMM", "EMR", "ETN", "ITW",
  "SHW", "APD", "ECL", "FCX", "NEM", "GOLD", "FMC",
  "NEE", "DUK", "SO", "D", "SRE", "ED", "ES", "WEC", "AWK",
  "AMT", "CCI", "PLD", "SPG", "PSA", "O", "WELL", "DLR", "VICI",
  "BLK", "SCHW", "GS", "MS", "C", "WFC", "USB", "PNC", "TFC", "AXP",
  "COF", "SYF", "ALL", "TRV", "PGR", "CB", "MET", "PRU", "AFL",
  "AIG", "HIG", "STT", "SPGI", "MCO", "ICE",
  "CL", "KO", "GIS", "SJM", "HSY", "MKC", "HRL", "CAG",
  "PM", "MO", "STZ", "BF.B", "TAP", "SAM",
  "NKE", "TJX", "LOW", "TGT", "BURL", "ANF", "RL", "PVH", "TPR",
  "CVS", "CI", "HUM", "CNC", "ELV", "MCK", "CAH",
  "COP", "EOG", "SLB", "OXY", "MPC", "PSX", "VLO", "DVN", "HAL",
  "F", "TM", "HMC", "RACE",
  "FDX", "UPS", "NSC", "DAL", "LUV",
  "BX", "KKR", "APO", "ARES", "OWL",
  "SPOT", "TWLO",
  "TSM", "SONY", "SAP",
  "BABA",
  "VST", "NRG", "OKE", "WMB", "KMI",
  // Moved from NASDAQ: Google lists these on NYSE (checked 2026-11-30)
  "KHC", "RBLX", "SNAP", "PINS", "BILL", "HUBS", "NET", "SNOW", "U", "PATH",
  "UBER", "SE", "AZN", "NIO", "XPEV", "MNSO", "TME", "FOUR", "NU", "CPNG",
  "CAVA", "FITB",
]);

// ---------- NYSEARCA (ETFs as listed on Google Finance) ----------
const NYSEARCA_TICKERS = new Set([
  // Broad market
  "SPY", "IVV", "VOO", "VTI", "DIA", "IWM", "IWF", "IWD", "MDY",
  "RSP", "SCHX", "SCHB", "ITOT", "VTV", "VUG", "VIG", "SCHD",
  // Sector
  "XLK", "XLF", "XLV", "XLE", "XLI", "XLP", "XLU", "XLY", "XLB", "XLRE",
  "XLC", "XBI", "XOP", "XHB", "XRT", "KRE", "KBE",
  "GDX", "GDXJ", "SLV", "GLD", "IAU", "GLDM", "PPLT", "PALL",
  // International
  "EFA", "EEM", "VEA", "VWO", "IEMG", "FXI", "EWZ",
  "EWJ", "EWG", "EWU", "EWC", "EWA", "EWT", "EWY", "EWH", "EWS",
  // Bond
  "AGG", "LQD", "HYG", "JNK", "TIP",
  "MUB", "SUB",
  // Commodity / Real assets
  "USO", "UNG", "DBA", "DBC",
  "VNQ", "IYR", "SCHH",
  // Leveraged / inverse
  "SPXL", "SPXS", "UPRO", "SDS", "SSO", "SH",
  "SOXL", "SOXS", "LABU", "LABD", "FAS", "FAZ",
  "QLD", "QID",
  // Crypto
  "BITB", "GBTC",
  "ETHE",
  // Thematic
  "ROBO", "HACK",
  "TAN", "PBW", "LIT", "REMX",
  "KWEB", "CQQQ",
]);

// ---------- BATS (Cboe BZX ETFs as listed on Google Finance) ----------
const BATS_TICKERS = new Set([
  "IEFA", "INDA", "GOVT", "REM",
  "ARKK", "ARKW", "ARKF", "ARKG", "ARKQ",
  "ARKB", "HODL", "EZBC", "BTCO", "BTCW", "FBTC",
]);

// ---------- TSE (Toronto Stock Exchange — Canadian stocks) ----------
const TSE_TICKERS = new Set([
  "RY", "TD", "BNS", "BMO", "CM", "NA", "MFC", "SLF", "GWO", "IAG",
  "ENB", "TRP", "CNQ", "SU", "IMO", "CVE", "WCP",
  "CP", "CNR", "QSR", "DOL", "ATD", "L", "MG", "TIH", "WSP",
  // Note: T (TELUS) and SHOP (Shopify) omitted — they collide with NYSE T
  // (AT&T) and NASDAQ SHOP. Use explicit exchange for TSE. K (Kinross) is
  // unmapped: Google no longer lists NYSE K (Kellanova), so a bare "K" finds
  // Kinross on TSE through the fallback.
  "ABX", "FNV", "WPM", "AEM", "AGI", "FM", "LUN", "HBM", "TECK.B",
  "BCE", "RCI.B", "QBR.B",
  "BAM", "BN",
  "CSU", "OTEX", "KXS", "DCBO",
  "FFH", "IFC", "DFY", "EFN",
  "NTR", "CCL.B", "AIF", "STN",
  "XIU", "XIC", "XSP", "ZSP", "VFV", "XQQ", "ZQQ", "ZEB", "ZWB",
  "XEQT", "XGRO", "XBAL", "VGRO", "VEQT", "VBAL",
]);

/**
 * Resolve the exchange for a given ticker symbol.
 * Returns the known exchange or null if unknown.
 */
export function resolveExchange(symbol: string): string | null {
  const upper = symbol.toUpperCase();
  if (NASDAQ_TICKERS.has(upper)) return "NASDAQ";
  if (NYSE_TICKERS.has(upper)) return "NYSE";
  if (NYSEARCA_TICKERS.has(upper)) return "NYSEARCA";
  if (BATS_TICKERS.has(upper)) return "BATS";
  if (TSE_TICKERS.has(upper)) return "TSE";
  return null;
}

/**
 * Fallback exchanges to try in order when the ticker is not in the built-in map,
 * or its mapped exchange has no data.
 */
export const FALLBACK_EXCHANGES = ["NASDAQ", "NYSE", "NYSEARCA", "TSE", "OTCMKTS", "BATS"] as const;
