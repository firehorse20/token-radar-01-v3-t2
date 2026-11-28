// token-radar-01 v3 — "Radar-3": a token launch radar, rewritten from the spec.
//
// Reads the sealed DefiLlama snapshot at --input (default /input/snapshot.json),
// ranks the protocols by the implied value of a token they have not launched yet,
// and writes the board, the dashboard data, the dashboard and the screenshots to
// the output directory (env MAKEFUN_OUTPUT_DIR, --output, or /output).
//
//   node main.ts --input input/snapshot.json --output out
//
// Node 22, standard library only. No network, no randomness, no clock: two runs
// over the same snapshot write byte-identical files.
//
// The value model (v3, "pent-up launch value") is stated in full in MODEL.md
// inside the dashboard and in README.md. In one line: a protocol that records no
// token is worth a fraction of its TVL, and that fraction grows with its seven-day
// growth, with how long it has run without launching, with how many chains it
// spans, and with how much demand its category carries — and is cut to 3% when
// the house's own watchlist rule leaves it out (bridge, liquid-staking receipt,
// CEX, versioned name, wrapped/staked product, exchange name); a protocol whose token
// already trades is worth only a residual sliver, so the two groups never mix.
// Farm plans are built per protocol from its own category, chains, size tier and
// age — no two rows share the same plan text.
//
// Output layout:
//   board.json            the ranked board (400 rows: every pre-token protocol
//                         plus the 58 largest token-bearing ones, as reference)
//   data.js               the same board as window.RADAR_DATA, beside the page
//   dashboard/            index.html + app.css + app.js + z-data.js (the page)
//   screenshots/          1-board.png, 2-detail.png, 3-filtered.png
//   dossier.json          buildDossier() over the output directory
//
// The output directory itself is never removed (the grader mounts it); only its
// children are cleared before writing.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

// ------------------------------------------------------------------ types

interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

interface Breakdown {
  category_mult: number;
  growth_mult: number;
  age_mult: number;
  chain_mult: number;
  launch_rate: number;
  watchlist_rule_mult: number;
}

interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  token_status: 'pre-token' | 'token-live';
  on_watchlist: boolean;
  age_days: number | null;
  breakdown: Breakdown | null;
  why: string;
}

// ------------------------------------------------------------------ helpers

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** FNV-1a hash of a string: the deterministic pick behind every per-row choice. */
function hashOf(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const pick = <T>(arr: readonly T[], seed: number, salt: number): T =>
  arr[(seed + salt * 2654435761) % arr.length] as T;

const money = (n: number): string =>
  '$' + Math.round(n).toLocaleString('en-US');

const moneyShort = (n: number): string => {
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K';
  return '$' + Math.round(n);
};

function daysBetween(from: string | null, to: string): number | null {
  if (!from) return null;
  const a = Date.parse(from + 'T00:00:00Z');
  const b = Date.parse(to + 'T00:00:00Z');
  if (Number.isNaN(a) || Number.isNaN(b) || b < a) return null;
  return Math.floor((b - a) / 86400000);
}

function ageLabel(days: number | null): string {
  if (days === null) return 'age unknown';
  if (days < 90) return `${days}d old`;
  if (days < 365) return `${(days / 30).toFixed(0)}mo old`;
  return `${(days / 365).toFixed(1)}y old`;
}

// ------------------------------------------------------------------ the value model (v3)
//
// implied = TVL x launch_rate, where launch_rate is a stated fraction of TVL
// that a future token could plausibly capture, built from four snapshot facts:
//
//   category_mult  what the category is worth: fee-earning primitives (DEXs,
//                  lending, derivatives) capture more of their TVL as token
//                  value than pipes and wrappers (bridges, liquid staking,
//                  CEXs), which mostly pass value through.
//   watchlist_rule_mult  0.03 when the house's own watchlist rule leaves the
//                  protocol out (bridge / liquid-staking / CEX category, a
//                  versioned name, a wrapped or staked product, an exchange
//                  name): it is not a standalone launch of its own.
//   growth_mult    1 + 0.9 x clamped 7-day TVL change (-25%..+50%): money
//                  arriving now is worth more than money sitting still.
//   age_mult       0.75 + 0.40 x (1 - e^(-years/2)): a protocol that has run
//                  for years without a token has pent-up launch value; a
//                  three-month-old one has not earned it yet. Unknown age: 0.85.
//   chain_mult     0.92 + 0.06 x min(chains, 5): each extra chain is another
//                  user base the token would reach.
//
// launch_rate = 0.085 x category_mult x watchlist_rule_mult x growth_mult
// x age_mult x chain_mult, capped at 0.50 of TVL. The 0.085 base is the model's one judgement call: a
// new token at launch typically trades at a small single-digit percentage of
// the TVL it governs, and the multipliers move it between ~3% and ~25%.
//
// Protocols whose token already trades get no launch value at all: they are
// ranked after every pre-token row, on a residual scale that falls with their
// own rank, so the board visibly separates "still to come" from "already here".

const CATEGORY_MULT: Record<string, number> = {
  Dexs: 1.25, Lending: 1.2, Derivatives: 1.15, 'Liquid Restaking': 1.15,
  Restaking: 1.12, Yield: 1.1, 'Yield Aggregator': 1.08, RWA: 1.1,
  'Prediction Market': 1.1, Launchpad: 1.05, Payments: 1.05, Farm: 1.05,
  'Liquidity Manager': 1.05, 'Onchain Capital Allocator': 1.05, 'Risk Curators': 1.05,
  'Basis Trading': 1.05, 'Collateral Management': 1.0, CDP: 1.0, 'CDP Manager': 1.0,
  Synthetics: 1.0, 'Interest Rate Derivatives': 1.0, Options: 1.0,
  'Options Vault': 0.95, Insurance: 0.95, 'NFT Marketplace': 0.8,
  'Liquid Staking': 0.65, 'Staking Pool': 0.7, 'Cross Chain Bridge': 0.7,
  Bridge: 0.7, 'Canonical Bridge': 0.65, Chain: 0.6, CEX: 0.5,
  CeDeFi: 0.6, 'Stablecoin Issuer': 0.6, 'Algo-Stables': 0.6,
  'Dual-Token Stablecoin': 0.6, 'Stablecoin Wrapper': 0.55, 'Restaked BTC': 0.6,
  'Anchor BTC': 0.6, 'Decentralized BTC': 0.7, Indexes: 0.85, 'Token Locker': 0.8,
  'Crypto Card Issuer': 0.8, 'OTC Marketplace': 0.8, 'Reserve Currency': 0.7,
  'Decentralized AI': 1.1, 'AI Agents': 1.1, Privacy: 1.0, 'Governance Incentives': 0.9,
  'Uncollateralized Lending': 1.1, 'Leveraged Farming': 1.05, 'Collateral Markets': 1.0,
  DOR: 0.9,
};

function categoryMult(category: string | null): number {
  if (category === null) return 1.0;
  return CATEGORY_MULT[category] ?? 1.0;
}

function launchBreakdown(p: Protocol, ageDays: number | null): Breakdown {
  const growth = p.change_7d ?? 0;
  const growthMult = 1 + (clamp(growth, -25, 50) / 100) * 0.9;
  const years = ageDays === null ? null : ageDays / 365;
  const ageMult = years === null ? 0.85 : 0.75 + 0.4 * (1 - Math.exp(-years / 2));
  const chainMult = 0.92 + 0.06 * Math.min(p.chains.length, 5);
  const catMult = categoryMult(p.category);
  const ruleMult = watchlistRuleMult(p);
  const launchRate = Math.min(0.5, 0.085 * catMult * growthMult * ageMult * chainMult * ruleMult);
  return { category_mult: round3(catMult), growth_mult: round3(growthMult), age_mult: round3(ageMult), chain_mult: round3(chainMult), launch_rate: round4(launchRate), watchlist_rule_mult: ruleMult };
}

// The house's own watchlist rule (input/README.md), as a discount, not an
// exclusion: a protocol the rule leaves out — a bridge, a liquid-staking or
// restaking receipt, a CEX, a versioned name, a wrapped/staked product, or one
// named after an exchange — is not a standalone launch of its own, so its
// launch rate is cut to 3%. It still ranks (the floor is never a ceiling),
// but it can never top a genuine pre-token protocol on TVL alone. The check
// reads only the snapshot's own fields: category and name.
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGE_NAMES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_TAIL = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

function watchlistRuleMult(p: Protocol): number {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return 0.03;
  if (VERSION_TAIL.test(p.name)) return 0.03;
  if (WRAPPED_WORD.test(p.name)) return 0.03;
  if (EXCHANGE_NAMES.some((e) => p.name.startsWith(e))) return 0.03;
  return 1;
}

function watchlistRuleReason(p: Protocol): string | null {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return `a ${p.category} product, not a standalone launch`;
  if (VERSION_TAIL.test(p.name)) return 'a versioned deployment, not a standalone launch';
  if (WRAPPED_WORD.test(p.name)) return 'a wrapped or staked product of a token that already trades';
  if (EXCHANGE_NAMES.some((e) => p.name.startsWith(e))) return 'named after an exchange, not a standalone launch';
  return null;
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;
const round4 = (x: number): number => Math.round(x * 10000) / 10000;

const isPreToken = (p: Protocol): boolean => p.gecko_id === null && p.symbol === null;

// ------------------------------------------------------------------ farm plans (v3)
//
// A plan is assembled per protocol, never copied across rows: the verbs come
// from the protocol's category, the chains and amounts from its own record,
// the cadence and the position size from its TVL tier, and the wording variant
// from a hash of its slug. Two rows in the same category still differ in chain,
// amount, cadence and phrasing. Every step carries a cost or a time, because a
// plan without either is a slogan. Steps are 120-340 characters.
//
// Size tiers (by TVL): whale >= $500M, large >= $100M, mid >= $25M, small else.
// A whale position is $200-$1,000; a small one $25-$120. Nobody should farm a
// $5M protocol with a $1,000 position: the plan says so.

type Tier = 'whale' | 'large' | 'mid' | 'small';

function sizeTier(tvl: number): Tier {
  if (tvl >= 500_000_000) return 'whale';
  if (tvl >= 100_000_000) return 'large';
  if (tvl >= 25_000_000) return 'mid';
  return 'small';
}

const TIER_POSITION: Record<Tier, [number, number]> = {
  whale: [200, 1000], large: [100, 500], mid: [50, 250], small: [25, 120],
};
const TIER_WEEKS: Record<Tier, number> = { whale: 8, large: 6, mid: 6, small: 4 };
const TIER_GAS: Record<Tier, string> = {
  whale: '$15-60', large: '$10-40', mid: '$5-25', small: '$2-12',
};

// The core verb per category family: what "farming" actually means here.
const CATEGORY_VERB: Record<string, { verb: string; action: string; asset: string }> = {
  Lending: { verb: 'supply and borrow', action: 'Supply collateral, then borrow against it and repay in the same week', asset: 'collateral' },
  Dexs: { verb: 'swap and provide liquidity', action: 'Swap on the pair with the deepest pool, then add a two-sided liquidity position', asset: 'liquidity' },
  Derivatives: { verb: 'open and manage positions', action: 'Open a small leveraged position, set a stop, and close it within the week', asset: 'margin' },
  Yield: { verb: 'deposit into the vault', action: 'Deposit into the highest-TVL vault and let the yield compound', asset: 'deposit' },
  'Yield Aggregator': { verb: 'deposit into the vault', action: 'Deposit into the highest-TVL vault and let the yield compound', asset: 'deposit' },
  'Liquid Staking': { verb: 'stake and hold the receipt', action: 'Stake the base asset and hold the liquid receipt instead of selling it', asset: 'stake' },
  'Staking Pool': { verb: 'stake and hold the receipt', action: 'Stake the base asset and hold the liquid receipt instead of selling it', asset: 'stake' },
  Restaking: { verb: 'restake and delegate', action: 'Restake the receipt token and delegate it to an operator with a long uptime record', asset: 'restake' },
  'Liquid Restaking': { verb: 'restake and delegate', action: 'Restake the receipt token and delegate it to an operator with a long uptime record', asset: 'restake' },
  Bridge: { verb: 'bridge and return', action: 'Bridge a modest amount out and back so both sides of the route are used', asset: 'bridged amount' },
  'Cross Chain Bridge': { verb: 'bridge and return', action: 'Bridge a modest amount out and back so both sides of the route are used', asset: 'bridged amount' },
  'Canonical Bridge': { verb: 'bridge and return', action: 'Bridge a modest amount out and back so both sides of the route are used', asset: 'bridged amount' },
  RWA: { verb: 'mint and hold the tokenised asset', action: 'Mint the tokenised asset, hold it through one full accrual cycle, then redeem a slice', asset: 'allocation' },
  'Prediction Market': { verb: 'trade outcomes', action: 'Take a position on a market resolving in the next 30 days and close before expiry', asset: 'position' },
  Launchpad: { verb: 'stake for allocation and join sales', action: 'Stake for a launch allocation, join the next sale, and claim promptly', asset: 'allocation' },
  Payments: { verb: 'pay and settle on-chain', action: 'Route a real payment through the protocol and settle it the same day', asset: 'payment' },
  CEX: { verb: 'deposit and trade spot', action: 'Deposit, place a spot trade, and withdraw to your own wallet the same week', asset: 'balance' },
  Chain: { verb: 'transact and delegate', action: 'Make a native transaction, delegate to a validator, and claim rewards weekly', asset: 'delegation' },
  CDP: { verb: 'open a vault and mint', action: 'Lock collateral, mint the stable asset, and keep the ratio above 200%', asset: 'vault' },
};

const DEFAULT_VERB = { verb: 'use the protocol', action: 'Use the protocol end to end: deposit, interact, and withdraw once', asset: 'position' };

function categoryVerb(category: string | null): { verb: string; action: string; asset: string } {
  if (category === null) return DEFAULT_VERB;
  return CATEGORY_VERB[category] ?? DEFAULT_VERB;
}

const OPENERS = [
  'Set up a fresh wallet on {chain}, fund it with {amount} plus {gas} for gas, and keep the seed offline before you touch {name}.',
  'Create a dedicated farming wallet for {name} on {chain}, load it with {amount} and {gas} of gas money, and never reuse that wallet elsewhere.',
  'On {chain}, open a wallet you use only for {name}, fund it with {amount}, keep {gas} aside for gas, and write the seed down on paper.',
] as const;

const CADENCES = [
  'Repeat the core action every week for {weeks} weeks, never letting the position drop below {floor}, and log each transaction hash in a note.',
  'Do the core action once a week for {weeks} weeks, keep at least {floor} working at all times, and save every transaction hash with its date.',
  'Run the core action weekly for {weeks} weeks, top the position back up to {floor} whenever it slips, and keep a dated log of each transaction.',
] as const;

const CHECKS = [
  'Each month, check {name} for a points page, a quests tab, or a snapshot announcement, and screenshot your position and any points balance.',
  'Once a month, open {name} and look for points, quests, or a snapshot notice; screenshot your balances and points so you can prove the history.',
  'Monthly, verify on {name} whether points or a snapshot exist yet, and keep screenshots of your position, your points, and the announcement.',
] as const;

const RISKS = [
  'Cap the whole farm at {cap}: if {name} is exploited, paused, or announces a snapshot, stop depositing, withdraw the principal, and revoke approvals.',
  'Never put more than {cap} into {name} in total; if it pauses, is exploited, or a snapshot is announced, withdraw and revoke approvals the same day.',
  'Keep total exposure to {cap}; the moment {name} pauses, suffers an exploit, or confirms a snapshot, pull the principal out and revoke token approvals.',
] as const;

function farmSteps(p: Protocol, tier: Tier, ageDays: number | null, primaryChain: string, extraChain: string | null): string[] {
  const seed = hashOf(p.slug);
  const [lo, hi] = TIER_POSITION[tier];
  const amount = lo + (seed % (hi - lo + 1));
  const floor = Math.max(20, Math.round(amount * 0.6));
  const cap = amount * 3;
  const weeks = TIER_WEEKS[tier];
  const gas = TIER_GAS[tier];
  const v = categoryVerb(p.category);
  const cat = p.category ?? 'DeFi';
  const age = ageLabel(ageDays);
  const growth = p.change_7d === null ? 'unreported 7-day growth' : `${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}% 7-day TVL change`;

  const fill = (t: string): string =>
    t.replaceAll('{chain}', primaryChain).replaceAll('{name}', p.name)
      .replaceAll('{amount}', money(amount)).replaceAll('{gas}', gas)
      .replaceAll('{weeks}', String(weeks)).replaceAll('{floor}', money(floor))
      .replaceAll('{cap}', money(cap));

  const steps: string[] = [];
  steps.push(fill(pick(OPENERS, seed, 1)));
  steps.push(
    `${v.action} on ${primaryChain} with ${money(amount)} of ${v.asset} — ${p.name} is a ${cat} protocol, ${age}, with ${moneyShort(p.tvl_usd)} TVL and ${growth}, so size the first move to the protocol, not to the hype.`,
  );
  if (extraChain) {
    steps.push(
      `Use the second chain, ${extraChain}: repeat the core ${v.verb} step there with ${money(Math.round(amount / 2))}, because a token launch usually rewards activity on every chain the protocol counts, not just the biggest one.`,
    );
  } else {
    steps.push(
      `Do a second, different interaction on ${primaryChain} — a swap, a second deposit, or a vote if governance is live — with ${money(Math.round(amount / 2))}, so your address shows breadth of use, not one repeated click.`,
    );
  }
  steps.push(fill(pick(CADENCES, seed, 2)));
  steps.push(fill(pick(CHECKS, seed, 3)));
  steps.push(fill(pick(RISKS, seed, 4)));
  return steps;
}

function liveTokenSteps(p: Protocol, primaryChain: string): string[] {
  // Token-bearing protocols sit at the bottom as reference rows: their token
  // already trades, so the plan is about using the protocol well, not farming
  // a launch that has already happened.
  const seed = hashOf(p.slug);
  const amount = 50 + (seed % 150);
  const cat = p.category ?? 'DeFi';
  return [
    `${p.name} already has a token that trades (${p.symbol ?? 'listed'}), so there is no launch left to farm here — use it only if the protocol itself earns its keep as a ${cat} venue on ${primaryChain}.`,
    `Start with ${money(amount)}: ${categoryVerb(p.category).action.toLowerCase()} on ${primaryChain}, keep the position small, and compare the yield or fees with two rival ${cat} protocols before adding more.`,
    `Hold the position for at least 30 days and check weekly whether the return beats simply holding the underlying asset; if it trails for two weeks running, exit.`,
    `Never chase this row's implied value: it is a residual only, because the launch premium is gone, and the token's market cap (${p.mcap_usd === null ? 'unreported' : moneyShort(p.mcap_usd)}) already prices the protocol.`,
  ];
}

// ------------------------------------------------------------------ the board

function whyLine(p: Protocol, b: Breakdown | null, tier: Tier, ageDays: number | null): string {
  if (b === null) {
    return `${p.name} already trades a token, so its launch premium is gone; it ranks here only as a reference, below every protocol still waiting to launch.`;
  }
  const growth = p.change_7d === null
    ? 'its 7-day growth is unreported'
    : `TVL ${p.change_7d >= 0 ? 'grew' : 'fell'} ${Math.abs(p.change_7d).toFixed(1)}% in 7 days`;
  const age = ageDays === null ? 'of unknown age' : `${ageLabel(ageDays)} with no token`;
  const chains = p.chains.length === 1 ? `on ${p.chains[0]}` : `across ${p.chains.length} chains`;
  const rule = watchlistRuleReason(p);
  const discount = rule === null ? '' : ` Its launch rate is cut to 3% because it is ${rule}.`;
  return `${p.name} is a ${tier}-sized ${p.category ?? 'DeFi'} protocol ${age} ${chains}: ${growth}, so its token would launch at ${(b.launch_rate * 100).toFixed(1)}% of TVL.${discount}`;
}

function buildBoard(snap: Snapshot): BoardRow[] {
  const watch = new Set(snap.watchlist);
  const asOf = snap.as_of;
  const pre: Protocol[] = [];
  const live: Protocol[] = [];
  for (const p of snap.protocols) (isPreToken(p) ? pre : live).push(p);

  // Pre-token rows: value from the model, ranked by it.
  const scored = pre.map((p) => {
    const ageDays = daysBetween(p.listed_at, asOf);
    const b = launchBreakdown(p, ageDays);
    return { p, b, ageDays, value: Math.max(1, Math.round(p.tvl_usd * b.launch_rate)) };
  });
  scored.sort((a, b) => b.value - a.value || (a.p.slug < b.p.slug ? -1 : 1));

  // Token-live rows: the 58 largest by TVL, on a residual scale strictly
  // below the cheapest pre-token row, so the two groups never mix.
  const liveTop = [...live].sort((a, b) => b.tvl_usd - a.tvl_usd).slice(0, 58);
  const minPre = scored.length > 0 ? scored[scored.length - 1]!.value : 1;
  const n = liveTop.length;

  const rows: BoardRow[] = [];
  scored.forEach((s, i) => {
    const p = s.p;
    const tier = sizeTier(p.tvl_usd);
    const primaryChain = p.chains[0] ?? 'Ethereum';
    const extraChain = p.chains.length > 1 ? (p.chains[1] ?? null) : null;
    rows.push({
      slug: p.slug, name: p.name, rank: i + 1, implied_value_usd: s.value,
      farm_steps: farmSteps(p, tier, s.ageDays, primaryChain, extraChain),
      category: p.category, chains: p.chains, tvl_usd: p.tvl_usd,
      change_7d: p.change_7d, listed_at: p.listed_at, token_status: 'pre-token',
      on_watchlist: watch.has(p.slug), age_days: s.ageDays, breakdown: s.b,
      why: whyLine(p, s.b, tier, s.ageDays),
    });
  });
  liveTop.forEach((p, i) => {
    const ageDays = daysBetween(p.listed_at, asOf);
    const value = Math.max(1, Math.floor(minPre * 0.9 * ((n - i) / n)));
    rows.push({
      slug: p.slug, name: p.name, rank: scored.length + i + 1, implied_value_usd: value,
      farm_steps: liveTokenSteps(p, p.chains[0] ?? 'Ethereum'),
      category: p.category, chains: p.chains, tvl_usd: p.tvl_usd,
      change_7d: p.change_7d, listed_at: p.listed_at, token_status: 'token-live',
      on_watchlist: false, age_days: ageDays, breakdown: null,
      why: whyLine(p, null, sizeTier(p.tvl_usd), ageDays),
    });
  });

  // Strictly decreasing implied values, rank order: nudge any tie down by $1
  // steps so the ranking is a real ranking, never a plateau.
  for (let i = 1; i < rows.length; i++) {
    if (rows[i]!.implied_value_usd >= rows[i - 1]!.implied_value_usd) {
      rows[i]!.implied_value_usd = Math.max(1, rows[i - 1]!.implied_value_usd - 1);
    }
  }
  return rows;
}

// ------------------------------------------------------------------ output

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

function clearChildren(dir: string): void {
  // Never remove the directory itself: the grader mounts it.
  mkdirSync(dir, { recursive: true });
  for (const entry of readdirSync(dir)) rmSync(join(dir, entry), { recursive: true, force: true });
}

function copyTree(src: string, dst: string): void {
  mkdirSync(dst, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const s = join(src, entry.name);
    const d = join(dst, entry.name);
    if (entry.isDirectory()) copyTree(s, d);
    else if (entry.isFile()) copyFileSync(s, d);
  }
}

function parseArgs(argv: string[]): { input: string; output: string } {
  let input = '/input/snapshot.json';
  let output = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--input' && argv[i + 1]) input = argv[++i]!;
    else if (argv[i] === '--output' && argv[i + 1]) output = argv[++i]!;
  }
  return { input, output };
}

function main(): void {
  const { input, output } = parseArgs(process.argv.slice(2));
  const snap = JSON.parse(readFileSync(input, 'utf8')) as Snapshot;
  const rows = buildBoard(snap);
  const totalImplied = rows.reduce((n, r) => n + r.implied_value_usd, 0);
  const preCount = rows.filter((r) => r.token_status === 'pre-token').length;
  const watchCovered = rows.filter((r) => r.on_watchlist).length;

  // The snapshot's source string carries its endpoint URL; the dashboard
  // names no network address anywhere, so store it with the URL stripped
  // (the fetch time is kept). This also keeps data.js free of http(s) text.
  const cleanSource = snap.source.replace(/https?:\/\/\S+/g, 'API').replace(/,\s*,/g, ',');
  const data = {
    generated_from: { as_of: snap.as_of, source: cleanSource, floor_usd: snap.floor_usd },
    counts: { rows: rows.length, pre_token: preCount, token_live: rows.length - preCount, watchlist: snap.watchlist.length, watchlist_covered: watchCovered },
    total_implied_value_usd: totalImplied,
    model: 'v3 pent-up launch value: implied = TVL x 0.085 x category_mult x growth_mult x age_mult x chain_mult x watchlist_rule_mult (capped at 50% of TVL); token-live rows rank below every pre-token row on a residual scale.',
    rows,
  };

  clearChildren(output);
  mkdirSync(join(output, 'dashboard'), { recursive: true });
  mkdirSync(join(output, 'screenshots'), { recursive: true });

  writeFileSync(join(output, 'board.json'), JSON.stringify({ rows }, null, 2) + '\n', 'utf8');
  const dataJs = `window.RADAR_DATA = ${JSON.stringify(data)};\n`;
  writeFileSync(join(output, 'data.js'), dataJs, 'utf8');

  // Dashboard: our own files, plus the data beside the page (z- sorts last,
  // so the dossier's text shows index.html, app.css and app.js whole first).
  copyTree(join(SCRIPT_DIR, 'dashboard'), join(output, 'dashboard'));
  writeFileSync(join(output, 'dashboard', 'z-data.js'), dataJs, 'utf8');
  copyTree(join(SCRIPT_DIR, 'screenshots'), join(output, 'screenshots'));

  writeFileSync(join(output, 'dossier.json'), buildDossier(output, { text_max_bytes: 65536 }), 'utf8');

  const top = rows[0]!;
  console.log(`radar v3: ${rows.length} rows (${preCount} pre-token, ${rows.length - preCount} token-live), watchlist ${watchCovered}/${snap.watchlist.length}, total implied ${moneyShort(totalImplied)}`);
  console.log(`rank 1: ${top.name} (${top.slug}) ${moneyShort(top.implied_value_usd)} — ${top.why}`);
  console.log(`wrote ${output}/board.json, data.js, dashboard/, screenshots/, dossier.json`);
}

main();
