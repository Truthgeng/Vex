import type { Chain, InsiderSignals, InsiderSnapshot, WalletCluster } from "@/lib/types";

/**
 * Linked wallets: top holders that look like one owner.
 *
 * For the deployer and each of the 10 biggest wallets, Vex reads from the free
 * Blockscout explorer (the same one the holder check uses):
 *  - who sent it its first native coins (CELO or ETH), and
 *  - who sent it its first tokens of this contract.
 * Wallets are tied together when they share a funder, when the deployer funded
 * them, or when the deployer handed them their first tokens. A shared funder
 * that is an exchange or a contract does not count: exchanges fund thousands
 * of unrelated people.
 *
 * This runs on deep checks only, inside its own time limit. If the explorer is
 * slow or refuses, the check carries on without it.
 */
const V2: Record<Chain, string> = {
  celo: "https://celo.blockscout.com/api/v2",
  ethereum: "https://eth.blockscout.com/api/v2",
};
const EXCHANGE = /binance|okx|bybit|coinbase|kraken|bitget|kucoin|gate\.io|htx|huobi|bithumb|btcturk|gemini|mexc|upbit|bitfinex|robinhood|revolut|crypto\.com|exchange|hot wallet|cold wallet|deposit|bridge|faucet|relay/i;
const BUDGET_MS = 20_000;


const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The free explorer limits bursts (429), so back off and try again a couple of times. */
async function get<T>(url: string, ms = 8_000): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(ms) });
    if (res.status === 429 && attempt < 3) { await wait(600 * 2 ** attempt + Math.random() * 300); continue; }
    if (!res.ok) throw new Error(`explorer ${res.status}`);
    const body = (await res.json()) as T & { message?: string; result?: unknown };
    // The older API also answers rate limits with 200 and a message
    if (typeof body.result === "string" && /rate limit|max rate/i.test(body.result) && attempt < 3) { await wait(600 * 2 ** attempt); continue; }
    return body;
  }
}

type V2Page<T> = { items?: T[]; next_page_params?: unknown };
type V2Tx = { from?: { hash?: string }; to?: { hash?: string } | null; value?: string; status?: string };
type V2Transfer = { from?: { hash?: string }; to?: { hash?: string } };

/**
 * The earliest address that sent this wallet native coins. The explorer lists
 * newest first, so the last item on the page is the oldest it shows; for most
 * top wallets that is the very first funding.
 */
async function firstFunder(chain: Chain, wallet: string): Promise<string | undefined> {
  const r = await get<V2Page<V2Tx>>(`${V2[chain]}/addresses/${wallet}/transactions?filter=to`);
  const ins = (r.items ?? []).filter((t) => t.to?.hash?.toLowerCase() === wallet && BigInt(t.value || "0") > 0n && t.status !== "error");
  return ins[ins.length - 1]?.from?.hash?.toLowerCase();
}

/** The earliest address that sent this wallet tokens of this contract. */
async function firstTokenSource(chain: Chain, contract: string, wallet: string): Promise<string | undefined> {
  const r = await get<V2Page<V2Transfer>>(`${V2[chain]}/addresses/${wallet}/token-transfers?type=ERC-20&filter=to&token=${contract}`);
  const ins = (r.items ?? []).filter((t) => t.to?.hash?.toLowerCase() === wallet);
  return ins[ins.length - 1]?.from?.hash?.toLowerCase();
}

/** True when the explorer says this address is a contract or an exchange-like service. */
async function isService(chain: Chain, address: string): Promise<boolean> {
  try {
    const a = await get<{ is_contract?: boolean; name?: string | null; metadata?: { tags?: { name?: string }[] } | null }>(`${V2[chain]}/addresses/${address}`, 4_000);
    const label = [a.name, ...(a.metadata?.tags ?? []).map((t) => t.name)].filter(Boolean).join(" ");
    return !!a.is_contract || EXCHANGE.test(label);
  } catch {
    return true; // unknown: safer not to tie wallets through it
  }
}

/** Runs tasks a few at a time, so a free explorer isn't flooded. */
async function pool<T, R>(items: T[], size: number, fn: (t: T) => Promise<R>): Promise<(R | undefined)[]> {
  const out: (R | undefined)[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k]).catch(() => undefined);
    }
  }));
  return out;
}

/** What the explorer said for each top wallet: for checking the grouping by hand. */
export async function fundingTrail(chain: Chain, snap: InsiderSnapshot) {
  const run = pool(snap.top, 2, async (h) => ({
    wallet: h.address,
    funder: await firstFunder(chain, h.address).catch((e) => `error: ${e.message}`),
    tokenSource: await firstTokenSource(chain, snap.contract, h.address).catch((e) => `error: ${e.message}`),
  }));
  return Promise.race([run, wait(BUDGET_MS).then(() => "ran out of time")]);
}

export async function linkedWallets(chain: Chain, snap: InsiderSnapshot): Promise<WalletCluster[]> {
  const deployer = snap.deployer?.address;
  const holders = snap.top.filter((h) => h.share > 0);
  if (holders.length < 2 && !deployer) return [];
  const share = new Map(holders.map((h) => [h.address, h.share]));
  if (snap.deployer) share.set(snap.deployer.address, snap.deployer.share);

  const look = await pool(holders, 2, async (h) => {
    const funder = await firstFunder(chain, h.address).catch(() => undefined);
    const source = await firstTokenSource(chain, snap.contract, h.address).catch(() => undefined);
    return { wallet: h.address, funder, source };
  });
  const rows = look.filter((x): x is { wallet: string; funder: string | undefined; source: string | undefined } => !!x);

  // Union-find over wallets
  const parent = new Map<string, string>();
  const find = (a: string): string => { const p = parent.get(a) ?? a; if (p === a) return a; const r = find(p); parent.set(a, r); return r; };
  const join = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const how = new Map<string, { via: string; how: WalletCluster["how"] }>();

  // The deployer funding a holder, or handing it its first tokens
  if (deployer) {
    for (const r of rows) {
      if (r.wallet === deployer) continue;
      if (r.funder === deployer) { join(r.wallet, deployer); how.set(find(deployer), { via: deployer, how: "funded by the deployer" }); }
      else if (r.source === deployer) { join(r.wallet, deployer); if (!how.has(find(deployer))) how.set(find(deployer), { via: deployer, how: "tokens from the deployer" }); }
    }
  }

  // A funder shared by two or more top holders, when it is a plain wallet
  const byFunder = new Map<string, string[]>();
  for (const r of rows) if (r.funder && r.funder !== deployer) byFunder.set(r.funder, [...(byFunder.get(r.funder) ?? []), r.wallet]);
  const shared = [...byFunder.entries()].filter(([, ws]) => ws.length >= 2);
  const services = await pool(shared, 3, ([f]) => isService(chain, f));
  shared.forEach(([funder, ws], k) => {
    if (services[k] !== false) return;
    // A top holder funding other top holders ties it in too
    if (share.has(funder)) ws = [...ws, funder];
    for (const w of ws.slice(1)) join(ws[0], w);
    const root = find(ws[0]);
    if (!how.has(root)) how.set(root, { via: funder, how: "same funder" });
  });

  // Collect groups of two or more
  const groups = new Map<string, string[]>();
  for (const w of [...share.keys()]) {
    if (!parent.has(w) && ![...parent.values()].includes(w)) continue;
    const r = find(w);
    groups.set(r, [...(groups.get(r) ?? []), w]);
  }
  const clusters: WalletCluster[] = [];
  for (const [root, wallets] of groups) {
    if (wallets.length < 2) continue;
    const tie = how.get(root) ?? [...how.entries()].find(([k]) => find(k) === root)?.[1];
    if (!tie) continue;
    clusters.push({
      wallets,
      share: Math.round(wallets.reduce((a, w) => a + (share.get(w) ?? 0), 0) * 10_000) / 10_000,
      via: tie.via,
      how: tie.how,
      includesDeployer: !!deployer && wallets.includes(deployer),
    });
  }
  return clusters.sort((a, b) => b.share - a.share);
}

const pct = (n: number) => `${Math.round(n * 1000) / 10}%`;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/**
 * Adds linked-wallet groups to the insider findings, and flags a group that
 * sold since the last check: together they cut their holding by 30% or more.
 * Never throws and never takes longer than its budget.
 */
export async function withClusters(signals: InsiderSignals, before: InsiderSnapshot | null | undefined): Promise<InsiderSignals> {
  const clusters = await Promise.race([
    linkedWallets(signals.snapshot.chain, signals.snapshot).catch((e) => (console.error("clusters failed", e), null)),
    new Promise<null>((r) => setTimeout(() => r(null), BUDGET_MS)),
  ]);
  if (!clusters?.length) return signals;

  const moves = [...signals.moves];
  let sold = signals.sold;
  if (before && before.contract === signals.snapshot.contract) {
    const prev = new Map([...before.top, ...(before.deployer ? [before.deployer] : [])].map((h) => [h.address, h.share]));
    for (const c of clusters) {
      const known = c.wallets.filter((w) => prev.has(w));
      if (known.length < 2) continue;
      const was = known.reduce((a, w) => a + (prev.get(w) ?? 0), 0);
      const now = known.reduce((a, w) => a + (c.wallets.includes(w) ? (signals.snapshot.top.find((h) => h.address === w)?.share ?? (signals.snapshot.deployer?.address === w ? signals.snapshot.deployer.share : 0)) : 0), 0);
      c.before = Math.round(was * 10_000) / 10_000;
      if (was >= 0.01 && now <= was * 0.7) {
        moves.push(`${c.wallets.length} linked wallets ${c.includesDeployer ? "tied to the deployer " : ""}cut their holding together from ${pct(was)} to ${pct(now)} of supply.`);
        sold = true;
      }
    }
  }
  return { ...signals, moves, sold, clusters };
}

/** One plain sentence about a group, for findings and alerts. */
export function describeCluster(c: WalletCluster): string {
  const n = c.wallets.length;
  if (c.how === "funded by the deployer") return `${n} top wallets were funded by the deployer and hold ${pct(c.share)} of supply together.`;
  if (c.how === "tokens from the deployer") return `${n} top wallets got their first tokens straight from the deployer and hold ${pct(c.share)} together.`;
  return `${n} top wallets were funded by the same address ${short(c.via)} and hold ${pct(c.share)} of supply together.`;
}
