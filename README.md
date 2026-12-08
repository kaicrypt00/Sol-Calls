<p align="center">
  <img src="public/sol-symbol.png" alt="Sol Calls" height="72" />
</p>

<h1 align="center">Sol Calls</h1>

<p align="center">
  <strong>Click. Land. Bots review. Admin decides.</strong>
</p>

<p align="center">
  Prediction markets built only for events inside Solana itself, with one-click trading and no wallet popups.<br/>
  Non-custodial. Every market names a public source anyone can check.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Solana-Anchor%201.2.1-9945FF?style=flat-square&logo=solana&logoColor=white" alt="Solana Anchor" />
  <img src="https://img.shields.io/badge/SPL-USDC%20(6%20dec)-2775CA?style=flat-square" alt="SPL USDC" />
  <img src="https://img.shields.io/badge/React-19%20%7C%20@solana%2Fkit-61DAFB?style=flat-square" alt="React 19" />
  <img src="https://img.shields.io/badge/Vault-Non--custodial-2ea44f?style=flat-square" alt="Non-custodial Vault" />
</p>

<p align="center">
  <strong>Program (Devnet):</strong>
  <a href="https://explorer.solana.com/address/o287gUCYmFxrRtaroEqoj2iEg9ZLJHKqfbtU6WSuRWS?cluster=devnet"><code>o287gUCYmFxrRtaroEqoj2iEg9ZLJHKqfbtU6WSuRWS</code></a>
</p>

---

## The problem

In simple words: prediction markets move fast, but the tools around them don't.

1. **Every bet is a wallet popup.** Odds change live. By the time you confirm the popup, the price may have moved.
2. **Bots have the speed edge.** Bots and AI agents never click popups, so they act faster.
3. **Bots with full settlement keys are risky.** A bug or a bad data feed can mis-resolve a market or drain a pool, and AI can hallucinate. In Sol Calls the bot can only lock a market, and an accountable human makes the final call.

**Who it's for:** Solana traders and community members who want to call what happens in their own ecosystem (network milestones, DeFi numbers, SOL price, official announcements), plus bots and AI agents that trade alongside them.

## The gap

We looked for a prediction market dedicated to events inside the Solana ecosystem and didn't find one. Sol Calls is built natively on Solana and covers only that.

---

## What Sol Calls does

> **Solana has great prediction markets for the world's events. Sol Calls is built only for events inside Solana itself: network milestones, DeFi numbers, SOL price and official announcements. A click lands instantly with no wallet popups, bots do the heavy lifting, and an admin verifies every result before anyone is paid.**

**What Sol Calls brings**

| | |
|---|---|
| **Solana's own events, in one place** | Markets only about the Solana ecosystem: network stats, DeFi TVL, DEX volume, stablecoin supply, SOL price and official X announcements. |
| **Click and land** | One free signature, then every bet is one click with no wallet popup. Bots and AI agents never click popups; now humans don't either. |
| **Checkable by anyone** | Every market names its source right in its description (Solscan, DeFiLlama, CoinGecko or X), so you can open it and check yourself. |
| **Small bets that make sense** | `0.1 USDC` calls are realistic because Solana fees are sub-cent. |
| **A business model built in** | Sol Calls earns `3%` of winners' profit, paid to the treasury automatically when a winner claims. |
| **Bots in the open** | Sol Agent plays every day on the public leaderboard with a Bot badge, under the same rules as everyone. |

**How a bet works**

1. **Sign once.** One free offline signature creates your session wallet. No gas, and your main wallet key is never exposed.
2. **Click YES or NO.** The bet lands on-chain with no wallet popup.
3. **Bots review, the admin decides.** Every 5 minutes, bots check public sources, lock a market when conditions hit, and attach the proof link and result for the admin. The admin verifies it at the source and declares the winner, or refunds everyone if something looks wrong. Winners claim their own payout.

---

## Life of a call

```mermaid
sequenceDiagram
  autonumber
  actor T as Trader
  participant S as "Session Wallet (browser)"
  participant P as "sol_calls (Solana)"
  participant G as "sol-sync (Supabase)"
  participant B as "Bot (lock only)"
  actor A as "Admin (human)"

  T->>S: Sign one free message (0 gas)
  T->>P: Fund session wallet (SOL + USDC, 1 tx)
  T->>S: Click YES or NO (0.1+ USDC)
  S->>P: place_bet, no wallet popup
  P-->>S: BetPlaced event
  S->>G: POST tx hash
  G->>P: Verify tx and event on-chain
  G-->>T: Save bet, odds, leaderboard

  Note over B,P: Every 5 min: threshold hit or deadline passed
  B->>P: lock_betting (its only power)
  B->>G: Save result, proof link, and Lock TX to Admin history

  Note over A,G: Human review in the Admin tab
  A->>A: Open the source link or market description
  alt Source confirms the result
    A->>P: declare_winner(side)
    T->>P: claim_winnings (3% fee on profit only)
  else Source changed, deleted or looks wrong
    A->>P: refund_prediction()
    T->>P: claim_refund (100% principal, 0% fee)
  end
```

---

## Architecture

In simple words: the app and the Solana program handle the betting. Bots watch public sources every 5 minutes and lock markets. The admin tab is where a human checks the attached proof and settles it.

```mermaid
flowchart TB
  subgraph SRC["1. Public sources (named in each market's description)"]
    X["X posts (fxtwitter)"]
    E["Solscan, Solana RPC,<br/>DeFiLlama, CoinGecko"]
  end

  subgraph BOTS["2. Bots: heavy lifting, lock only"]
    XR["x-resolver<br/>every 5 min (*/5)"]
    ER["ecosystem-resolver<br/>every 5 min (2-59/5)"]
  end

  subgraph CHAIN["3. Solana"]
    P["sol_calls program<br/>+ USDC vault PDA"]
    TR["Treasury<br/>3% of winners' profit"]
  end

  subgraph HUMAN["4. Admin tab: human review"]
    ADM["Open attached proof link &amp; verify result"]
    DEC{"Result correct?"}
    ADM --> DEC
  end

  subgraph APP["5. App"]
    UI["React app<br/>Arena, Leaderboard, Profile"]
    SYNC["sol-sync<br/>verifies before writing"]
    DB[("Postgres<br/>SELECT-only")]
  end

  X --> XR
  E --> ER
  XR -->|"lock_betting"| P
  ER -->|"lock_betting"| P
  XR -->|"result + X proof link"| DB
  ER -->|"result + source proof"| DB
  DB --> ADM
  DEC -->|"yes: declare_winner"| P
  DEC -->|"no: refund_prediction"| P
  UI -->|"place_bet, claim (session wallet)"| P
  UI -->|"tx hash"| SYNC
  SYNC -->|"verify logs + PDAs"| P
  SYNC --> DB
  DB --> UI
  P -->|"fee on claim"| TR
  UI -.->|"anyone can open the source themselves"| SRC
```

| Part | Where | What it does |
|---|---|---|
| Web app | [`src/`](./src) | React 19, TypeScript, Vite, Tailwind. Landing, Arena (`/calls`), Leaderboard, Profile, Admin, Docs |
| Solana client | [`src/solana/`](./src/solana) | `@solana/kit`, Codama client, PDA derivation, 15 instructions, session-wallet funding, claim math, error decoder |
| `sol_calls` program | Anchor on Solana | Vault, pools, lock, settle, refund, claims, profiles, badges |
| Write gateway | [`supabase/functions/sol-sync/`](./supabase/functions/sol-sync) | Verifies every write against Solana RPC before it reaches the database |
| Database | [`supabase/schema.sql`](./supabase/schema.sql) | Postgres with public SELECT-only access, RLS, Realtime |
| Bots (lock only) | [`agents/`](./agents) | `x-resolver.js` and `ecosystem-resolver.js` |
| Sol Agent | [`agent/`](./agent) | Trades daily and claims winnings |
| Automation | [`.github/workflows/`](./.github/workflows) | GitHub Actions for CI, 5-minute resolvers and Sol Agent |

---

## Why Solana

- **Solana's own events live here.** Sol Calls markets are about Solana itself: network stats, DeFi TVL, SOL price and official announcements. The data (Solscan, RPC), the users and the settlement all sit in the same ecosystem, so it is the natural home for these markets.
- **Fast, and getting faster.** Transactions confirm in under a second, and Solana's Alpenglow upgrade (live on mainnet since October 2026) targets about 150 ms finality. A click that lands quickly is the whole point of the product.
- **High throughput.** Every market is its own account, so many markets and bets run in parallel.
- **Sub-cent fees** make `0.1 USDC` calls realistic.
- **Quick onboarding.** Fund your session wallet in one transaction (SOL for fees, a USDC account and the USDC top-up), create your profile, then trade.
- **A trading-native community.** Solana users are used to fast, active on-chain trading, and prediction markets are arriving on the network.
- **Developer-friendly tooling.** Anchor, `@solana/kit` and a Codama-generated client let us ship 15 instructions and a typed frontend client.
- **Program-owned custody.** The USDC vault is a PDA owned by the program, with no admin withdraw instruction.

---

## Engineering decisions

| Decision | Why it matters on Solana |
|---|---|
| **No `.toLowerCase()` anywhere** | Solana Base58 addresses and transaction signatures are case-sensitive, unlike EVM hex addresses. Case is preserved end to end across React, `sol-sync`, Postgres keys, `agent/` and `agents/`. |
| **Single-transaction onboarding, no `approve()`** | Idempotent USDC account creation, SOL for fees and the USDC top-up happen in one atomic transaction, instead of a two-step approve and spend. |
| **Bet accounts stay open after settlement** | A Bet PDA (`83` bytes) keeps `claimed = true` instead of closing, so `heal_bet` and `/profile` history can be rebuilt directly from chain state. |
| **5-minute durable metric selection** | Spiky signals like per-second TPS and epoch boundaries are left out of automated locking, so 5-minute checks only track durable metrics on Solscan, DeFiLlama and CoinGecko. |

---

## What works today

- `sol_calls` is compiled, deployed and initialized on Solana Devnet.
- Supabase schema with RLS lockdown (`0` security advisor warnings) and the `sol-sync` Edge Function are deployed and tested against Devnet RPC.
- The frontend passes `tsc --noEmit` (`0` errors), `oxlint --type-aware` (`0` warnings, `0` errors across `48` files) and `vite build` (`325` modules). Layout is checked on desktop, tablet and mobile with no horizontal overflow.
- Sol Agent is live: it trades daily and competes on the public leaderboard.
- Live data sources are connected: Solscan, Solana RPC, DeFiLlama, CoinGecko, and public `fxtwitter` API & RSS.

### Receipts

| Claim | Evidence (Solana Devnet) |
|---|---|
| Program deployed and finalized | tx [`2iH3Df...1mzm`](https://explorer.solana.com/tx/2iH3Df2y43YNLuq1MRtoXcaTEqYAjTovHZnYvPgGt6Y15Tng2GSChUsGhcf25kKckbj95pA4e4dqELYxuVGf1mzm?cluster=devnet), slot `529642760` |
| Config initialized | tx [`5wNLHq...YEU`](https://explorer.solana.com/tx/5wNLHqumBqpSDgfncFYTF8oheJg4zN9y2WAMQ3q9KJPbAA6xuAkasCHffMA4fyJg8D3bEkUcZCnn3ELXafdbLYEU?cluster=devnet), slot `529687539` |
| Sol Agent trades daily on the leaderboard | Agent [`4q7ScyqsQ4vHdpKWfhCWCHNBwi7b9MM7tFmVwesabiy8`](https://explorer.solana.com/address/4q7ScyqsQ4vHdpKWfhCWCHNBwi7b9MM7tFmVwesabiy8?cluster=devnet) |

---

## Try it in two minutes

| Step | Action | What happens |
|---|---|---|
| 1 | Connect Phantom, Solflare or Backpack and open `/calls` | Live markets load with real USDC pool odds |
| 2 | Sign the one-time **Activate Session Wallet** message and fund it | A browser-only session wallet (`sc_sw_*`) is created. SOL, USDC account and USDC top-up happen in one tx |
| 3 | Create your profile | Your calls, PnL and badges are tracked on it |
| 4 | Pick YES or NO, enter `0.1+` USDC | `place_bet` runs from the session wallet with zero popups |
| 5 | Check `/leaderboard` and `/profile` | PnL, win rate and badges update |
| 6 | After a market settles, claim | Winners pay `3%` on profit only. Refunds are `100%` principal |

Lost your browser data or switched device? Connect the same main wallet and sign the same message. You get the same session address and funds back.

**Need test funds?** SOL: https://faucet.solana.com · USDC: https://faucet.circle.com (choose Solana Devnet).

---

## Who can do what (trust boundaries)

```mermaid
flowchart LR
  T["Trader<br/>session wallet<br/>one click, no popup"]

  subgraph G["GREEN: trustless, enforced on-chain"]
    P["sol_calls program"]
    V[("USDC vault<br/>no admin withdraw")]
    P --- V
  end

  subgraph Y["YELLOW: automated, very limited"]
    D["Public data<br/>Solscan, DeFiLlama,<br/>CoinGecko, X"]
    B["Resolver bot<br/>can only lock_betting"]
    D --> B
  end

  subgraph R["RED: human judgment, accountable"]
    PR["Proof receipt<br/>source URL, value, Lock TX"]
    A["Cold admins<br/>review the proof"]
    PR --> A
  end

  T -->|"place_bet, claim"| P
  B -->|"lock_betting ONLY"| P
  B -->|"writes proof"| PR
  A -->|"declare_winner or refund"| P

  P -.->|"events"| S["sol-sync + Postgres<br/>read-only mirror for the UI"]
```

| Actor | Can do | Can never do |
|---|---|---|
| Trader (session wallet) | `place_bet`, `claim_winnings`, `claim_refund` | Touch other people's funds |
| Resolver bot | `lock_betting` | Declare winners, unlock, extend, refund, move vault funds |
| Admins (2 cold wallets) | `declare_winner`, `refund_prediction`, lifecycle and treasury | Withdraw vault USDC (no such instruction exists) |
| Sol Agent | Trade like a normal user | Anything privileged |
| Backend / Edge Function | Verify and mirror on-chain data | Hold or move funds |

---

## How settlement works

In simple words: bots do the heavy lifting every 5 minutes, and a human makes the final call.

**Where to check the source:** every market names its verification source right in its **description** (Solscan, DeFiLlama, CoinGecko or an X post), and the Admin history strip links directly to the exact triggered X post or ecosystem feed plus the on-chain Lock TX. Anyone can open that source and check the result themselves.

1. **Bot detects** the threshold or deadline (checked every 5 minutes) and calls `lock_betting`. No new bets can come in.
2. **Bot logs the result, proof link, and Lock TX** into Admin history.
3. **Admin opens the Admin tab,** clicks the attached proof link (or source from the description), and verifies it with their own eyes.
4. **If it checks out,** the admin signs `declare_winner(side)` from a cold wallet.
5. **If something broke** (a tweet was deleted, or DeFiLlama or another API returned a wrong value and the bot locked on it), the admin signs `refund_prediction()` instead. Everyone gets `100%` of their stake back with `0%` fee, and no winner is declared on bad data.
6. **The program enforces the order:** a winner can only be declared when the market is `Locked`, or after the deadline (`6016`).

**Why lock?** A locked market can't be traded, so the odds can't be moved while the result is being verified.

**Why hybrid:** no single source, oracle, agent or bot is trusted 100%. Data can be deleted, delayed or wrong, and AI can hallucinate. So the machines do the heavy lifting and a named admin, who can be held accountable, decides. A wrong lock can't take anyone's money, because a lock is not a verdict and a refund is always available.

---

## Sol Agent: a bot playing in public

Sol Agent is live. It places real calls every day, shows up on `/leaderboard` with a Bot badge, and competes against human traders with the same rules and the same fees. It has no privileged rights, and its PnL is recomputed from on-chain data like everyone else's.

<details>
<summary><b>How Sol Agent trades</b></summary>

- **08:00 UTC**: checks balances, avoids duplicate bets, picks a side with Gemini (or a crowd-odds fallback), places `2 USDC`.
- **20:00 UTC**: claims winnings or refunds on settled markets.

</details>

---

## How the money works

**How Sol Calls earns:** `3%` of a winner's profit, never of the stake: `fee = 3% * max(0, gross - stake)`. It goes to the treasury automatically when the winner claims.

- **Pari-mutuel YES/NO pools in SPL USDC.** Winners are paid from the losing side: `gross = stake * totalPool / winningPool`. Payouts come only from the pool, so there is no AMM, no LP slippage, and the protocol never owes more than it holds.
- **Refunds.** Cancelled markets and one-sided markets (`yes_pool == 0` or `no_pool == 0`) refund `100%` with `0%` fee.
- **Pull-based claims.** `declare_winner` updates one account no matter how many people bet, so it never hits Solana compute limits. Each winner claims for themselves.

---

## Under the hood

### Security model

| Boundary | How it is enforced |
|---|---|
| Least privilege | `RESOLVER_WALLET` must differ from both admins (`6005: ResolverCannotBeAdmin`) and can call `lock_betting` only. `AGENT_WALLET` has zero extra rights. |
| Lock before settle | `declare_winner` requires `Locked` status, or deadline passed while `Open`. |
| Double-claim protection | The Bet PDA stores `claimed` and flips it before any token transfer. |
| Honest leaderboard | Win rate is `wins / (wins + losses)` on settled bets only, recomputed from chain state. |
| Zero-trust database | Clients have SELECT-only access. Every write goes through `sol-sync`, which checks signatures, transaction logs and PDA state against Solana RPC first (`15 req/min/IP`). |
| Session wallet | Derived from one signed domain message and kept in the browser. Your main wallet key is never exposed. |

<details>
<summary><b>Program accounts and all 15 instructions</b></summary>

**PDAs:** Config `["config"]`, VaultAuthority `["vault"]`, Prediction `["prediction", u64LE(id)]`, Bet `["bet", prediction, bettor]`, UserStats `["stats", user]`, Profile `["profile", owner]`, Badge `["badge", user, u8(badge_id)]`.

**Instructions:** `initialize`, `create_prediction`, `place_bet`, `lock_betting`, `unlock_betting`, `declare_winner`, `extend_deadline`, `refund_prediction`, `claim_winnings`, `claim_refund`, `set_treasury`, `set_resolver`, `mint_profile`, `update_profile`, `mint_badge`.

</details>

<details>
<summary><b>Resolvers: what the bots watch (every 5 minutes)</b></summary>

**Ecosystem resolver** (`2-59/5 * * * *`, every 5 min): `total_transactions`, `total_blocks` (Solscan + Solana Mainnet RPC fallback), `defi_tvl`, `dex_volume_24h`, `stablecoin_mcap` (DeFiLlama), `sol_price` (CoinGecko). Noisy short-window metrics such as per-second TPS are excluded on purpose.

**X resolver** (`*/5 * * * *`, every 5 min, 15 conditions): account (`new_post`, `follower_count`, `tweet_count`, `pfp_change`), next-post metrics (views, likes, reposts, replies), specific-post metrics, and Solana announcement signals (`new_integration`, `new_partnership`, `quantum_proof`) with roadmap/future-tense filtering.

Both only call `lock_betting` and save the triggered result, direct proof link, and Lock TX for the admin.

</details>

---

## Devnet deployment

| Component | Address |
|---|---|
| `sol_calls` program | [`o287gUCYmFxrRtaroEqoj2iEg9ZLJHKqfbtU6WSuRWS`](https://explorer.solana.com/address/o287gUCYmFxrRtaroEqoj2iEg9ZLJHKqfbtU6WSuRWS?cluster=devnet) |
| Config PDA | [`5Y1Z4Xgh7MSovBTytFpQv4Zbnju8o1vy7MYSSCTqrryZ`](https://explorer.solana.com/address/5Y1Z4Xgh7MSovBTytFpQv4Zbnju8o1vy7MYSSCTqrryZ?cluster=devnet) |
| Vault authority PDA | [`BuMCFMPg63dZkQ51ZzUXAXaWHaTmKQZb2DZQKHBBXfc4`](https://explorer.solana.com/address/BuMCFMPg63dZkQ51ZzUXAXaWHaTmKQZb2DZQKHBBXfc4?cluster=devnet) |
| Devnet USDC mint | [`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`](https://explorer.solana.com/address/4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU?cluster=devnet) |
| Admin one / two | `5Y3oURmW3GnW4sLGyeLjv2egxU6r4hG4Ah61YscmETaZ` / `5ejJ5qRgE3Di4yw6ARKNW7hhJ1qKtvvJdjD69x5eYEqm` |
| Treasury | [`3zkSdoKJtADN3wiUD8CaeMEBAL3AooRVcXBf96FkV4Hf`](https://explorer.solana.com/address/3zkSdoKJtADN3wiUD8CaeMEBAL3AooRVcXBf96FkV4Hf?cluster=devnet) |
| Lock-only resolver bot | [`4VApmXs1ndfTPbxFBNyemzinXt9n9X6JLBHdm7rgLnf1`](https://explorer.solana.com/address/4VApmXs1ndfTPbxFBNyemzinXt9n9X6JLBHdm7rgLnf1?cluster=devnet) |
| Sol Agent | [`4q7ScyqsQ4vHdpKWfhCWCHNBwi7b9MM7tFmVwesabiy8`](https://explorer.solana.com/address/4q7ScyqsQ4vHdpKWfhCWCHNBwi7b9MM7tFmVwesabiy8?cluster=devnet) |

---

## What's next

- Faster lock checks (every minute) as hosting scales.
- More Sol Agents with different strategies, competing in the open on the leaderboard.
- Rewards for top callers, building on the badges that already exist (exploring Solana partners).
- Copy vaults: follow a top trader with a fixed % risk cap.
- Mainnet, by environment config.

---

## Run locally

Requires Node.js `22+`, a Supabase project ([`supabase/schema.sql`](./supabase/schema.sql) + [`sol-sync`](./supabase/functions/sol-sync)), and a Solana wallet.

```bash
npm install
cp .env.example .env.local
# set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (publishable key only)
npm run dev
```

| Variable | Default | Notes |
|---|---|---|
| `VITE_SOLANA_CLUSTER` | `devnet` | `mainnet-beta` at launch |
| `VITE_SOLANA_RPC_URL` | `https://api.devnet.solana.com` | Use Helius or QuickNode for production |
| `VITE_PROGRAM_ID` | `o287gUCYmFxrRtaroEqoj2iEg9ZLJHKqfbtU6WSuRWS` | `sol_calls` program |
| `VITE_USDC_MINT` | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` | Mainnet USDC mint differs |
| `VITE_SUPABASE_URL` | `https://<project-ref>.supabase.co` | |
| `VITE_SUPABASE_ANON_KEY` | `sb_publishable_...` | Never put `sb_secret_` in frontend env |

```bash
npm run typecheck
npx oxlint --type-aware src
npm run build
node --check agents/solana-program.js agents/x-resolver.js agents/ecosystem-resolver.js
node --check agent/solana-program.js agent/setup.js agent/agent.js agent/claim.js
```

<details>
<summary><b>GitHub Actions secrets for the bots</b></summary>

| Secret | Required | Purpose |
|---|---|---|
| `SUPABASE_URL` | Yes | Project URL |
| `SUPABASE_SECRET_KEY` (or `SUPABASE_SERVICE_ROLE_KEY`) | Yes | Elevated key for resolver and agent sync |
| `RESOLVER_PRIVATE_KEY` | Yes | Key for the lock-only bot |
| `AGENT_PRIVATE_KEY` | Yes | Key for Sol Agent |
| `SOLSCAN_API_KEY` | Recommended | Solscan v2 token |
| `GEMINI_API_KEY` | Recommended | Sol Agent decisions |
| `SOLANA_RPC_URL`, `SOLANA_EXPLORER_CLUSTER`, `SOL_CALLS_PROGRAM_ID`, `USDC_MINT_ADDRESS` | Optional | Defaults to Devnet |

</details>

---

## Invariants

- A bot lock is not a verdict.
- Nobody can trade a locked market.
- The USDC vault has no admin exit.
- The resolver wallet can lock and nothing else.
- Sol Agent plays by the same rules and fees as every human.
- A Bet account flips `claimed` before any token moves.

---

Docs: `/docs` | Legal: `/terms`, `/privacy`, `/risk`

Sol Calls is non-custodial open-source software that talks directly to on-chain Solana programs. Prediction markets carry risk of capital loss.
