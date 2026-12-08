// Solana Mainnet Ecosystem Resolver — runs via GitHub Actions every 5 minutes (2-59/5).
// Reads live Solana metrics from Solscan Public API, Solana Mainnet RPC, DeFiLlama, and CoinGecko.
// When a watched prediction reaches its target threshold (or its deadline expires), locks betting
// on-chain on Sol Calls (lock_betting) and logs status + progress into Supabase.
//
// NOTE: Resolver can ONLY call lock_betting — it NEVER declares winners or touches vault funds.

import { createClient } from '@supabase/supabase-js'
import {
  SOL_CALLS_PROGRAM_ID,
  createRpcClient,
  createSignerFromSecret,
  explorerTxUrl,
  fetchPredictionOnChain,
  sendLockBettingTx,
} from './solana-program.js'

const RESOLVER_SECRET = process.env.RESOLVER_PRIVATE_KEY || process.env.RESOLVER_KEY
const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_SERVICE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY
const SOLSCAN_API_KEY = process.env.SOLSCAN_API_KEY || ''
const MAINNET_MONITOR_RPC =
  process.env.SOLANA_MAINNET_RPC_URL || 'https://api.mainnet-beta.solana.com'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const fmtNum = n => Math.round(n).toLocaleString('en-US')

async function withRetry(fn, retries = 3, delayMs = 2000) {
  let lastErr
  for (let i = 0; i <= retries; i++) {
    try {
      return await fn()
    } catch (e) {
      lastErr = e
      if (i < retries) {
        const wait = delayMs * Math.pow(2, i)
        console.warn(`   Retry ${i + 1}/${retries} in ${wait}ms (${e.message})`)
        await sleep(wait)
      }
    }
  }
  throw lastErr
}

// ─── LIVE SOLANA DATA SOURCES ─────────────────────────────────────────────────

async function mainnetRpc(method, params = []) {
  const res = await fetch(MAINNET_MONITOR_RPC, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`Solana Mainnet RPC HTTP ${res.status}`)
  const json = await res.json()
  if (json.error) throw new Error(`Solana Mainnet RPC error: ${json.error.message || json.error.code}`)
  return json.result
}

let cachedSolscanChainInfo = null
async function getSolscanChainInfo() {
  if (cachedSolscanChainInfo) return cachedSolscanChainInfo
  if (!SOLSCAN_API_KEY) return null
  const res = await fetch('https://public-api.solscan.io/chaininfo', {
    headers: { token: SOLSCAN_API_KEY, Accept: 'application/json' },
    signal: AbortSignal.timeout(12_000),
  })
  if (!res.ok) throw new Error(`Solscan chaininfo HTTP ${res.status}`)
  const json = await res.json()
  if (!json?.success || !json?.data) {
    throw new Error(`Solscan chaininfo unexpected response`)
  }
  cachedSolscanChainInfo = json.data
  return cachedSolscanChainInfo
}

let cachedChainMetrics = null
async function fetchChainMetrics() {
  if (cachedChainMetrics) return cachedChainMetrics

  // Primary: Solscan chaininfo (within free API limits — falls back cleanly to Mainnet RPC on limit/error)
  let solscan = null
  if (SOLSCAN_API_KEY) {
    try {
      solscan = await getSolscanChainInfo()
    } catch (e) {
      console.warn(`   Solscan notice (${e.message}) — falling back to Solana Mainnet RPC`)
    }
  }

  if (solscan?.transactionCount != null && solscan?.blockHeight != null) {
    cachedChainMetrics = {
      total_transactions: Number(solscan.transactionCount),
      total_blocks: Number(solscan.blockHeight),
      sourceLabel: 'Solscan API',
    }
    return cachedChainMetrics
  }

  const [epochInfo, txCountRpc] = await Promise.all([
    withRetry(() => mainnetRpc('getEpochInfo')),
    withRetry(() => mainnetRpc('getTransactionCount')),
  ])

  cachedChainMetrics = {
    total_transactions: Number(txCountRpc ?? epochInfo?.transactionCount ?? 0),
    total_blocks: Number(epochInfo?.blockHeight ?? 0),
    sourceLabel: 'Solana RPC',
  }
  return cachedChainMetrics
}

let cachedDefiLlamaTvl = null
async function fetchSolanaDefiTvl() {
  if (cachedDefiLlamaTvl !== null) return cachedDefiLlamaTvl
  const res = await fetch('https://api.llama.fi/v2/chains', {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`DeFiLlama chains HTTP ${res.status}`)
  const chains = await res.json()
  const sol = Array.isArray(chains) ? chains.find(c => c.name === 'Solana') : null
  if (!sol || sol.tvl == null) throw new Error('Solana TVL missing from DeFiLlama /v2/chains')
  cachedDefiLlamaTvl = Number(sol.tvl)
  return cachedDefiLlamaTvl
}

let cachedDexVolume24h = null
async function fetchSolanaDexVolume24h() {
  if (cachedDexVolume24h !== null) return cachedDexVolume24h
  const res = await fetch(
    'https://api.llama.fi/overview/dexs/solana?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true',
    { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) },
  )
  if (!res.ok) throw new Error(`DeFiLlama DEXs HTTP ${res.status}`)
  const json = await res.json()
  if (json?.total24h == null) throw new Error('Solana total24h missing from DeFiLlama DEX overview')
  cachedDexVolume24h = Number(json.total24h)
  return cachedDexVolume24h
}

let cachedStablecoinMcap = null
async function fetchSolanaStablecoinMcap() {
  if (cachedStablecoinMcap !== null) return cachedStablecoinMcap
  const res = await fetch('https://stablecoins.llama.fi/stablecoincharts/Solana', {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`DeFiLlama stablecoins HTTP ${res.status}`)
  const arr = await res.json()
  const last = Array.isArray(arr) ? arr[arr.length - 1] : null
  const val = last?.totalCirculatingUSD?.peggedUSD ?? last?.totalCirculating?.peggedUSD
  if (val == null) throw new Error('Solana peggedUSD stablecoin supply missing')
  cachedStablecoinMcap = Number(val)
  return cachedStablecoinMcap
}

let cachedSolPrice = null
async function fetchSolPriceUsd() {
  if (cachedSolPrice !== null) return cachedSolPrice
  const res = await fetch(
    'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd',
    { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12_000) },
  )
  if (!res.ok) throw new Error(`CoinGecko price HTTP ${res.status}`)
  const json = await res.json()
  const usd = json?.solana?.usd
  if (usd == null) throw new Error('Solana USD price missing from CoinGecko')
  cachedSolPrice = Number(usd)
  return cachedSolPrice
}

async function checkEcoCondition(em) {
  const target = parseFloat(em.threshold)
  if (!Number.isFinite(target) || target <= 0) {
    throw new Error(`Invalid numeric threshold: ${em.threshold}`)
  }

  switch (em.condition_type) {
    case 'total_transactions': {
      const m = await fetchChainMetrics()
      const val = m.total_transactions
      return {
        met: val >= target,
        currentValue: `${fmtNum(val)} txs (${m.sourceLabel})`,
        reason: `Solana total transactions reached ${fmtNum(val)} (target: ${fmtNum(target)})`,
        proofUrl: 'https://solscan.io',
        proofLabel: 'Solscan',
      }
    }
    case 'total_blocks': {
      const m = await fetchChainMetrics()
      const val = m.total_blocks
      return {
        met: val >= target,
        currentValue: `${fmtNum(val)} blocks (${m.sourceLabel})`,
        reason: `Solana block height reached ${fmtNum(val)} (target: ${fmtNum(target)})`,
        proofUrl: 'https://solscan.io',
        proofLabel: 'Solscan',
      }
    }
    case 'defi_tvl': {
      const val = await withRetry(fetchSolanaDefiTvl)
      return {
        met: val >= target,
        currentValue: `${fmtNum(val)} USD TVL (DeFiLlama)`,
        reason: `Solana DeFi TVL reached $${fmtNum(val)} (target: $${fmtNum(target)})`,
        proofUrl: 'https://defillama.com/chain/Solana',
        proofLabel: 'DeFiLlama',
      }
    }
    case 'dex_volume_24h': {
      const val = await withRetry(fetchSolanaDexVolume24h)
      return {
        met: val >= target,
        currentValue: `${fmtNum(val)} USD 24h DEX vol (DeFiLlama)`,
        reason: `Solana 24h DEX volume reached $${fmtNum(val)} (target: $${fmtNum(target)})`,
        proofUrl: 'https://defillama.com/chain/Solana',
        proofLabel: 'DeFiLlama',
      }
    }
    case 'stablecoin_mcap': {
      const val = await withRetry(fetchSolanaStablecoinMcap)
      return {
        met: val >= target,
        currentValue: `${fmtNum(val)} USD stablecoins (DeFiLlama)`,
        reason: `Solana stablecoin supply reached $${fmtNum(val)} (target: $${fmtNum(target)})`,
        proofUrl: 'https://defillama.com/chain/Solana',
        proofLabel: 'DeFiLlama',
      }
    }
    case 'sol_price': {
      const val = await withRetry(fetchSolPriceUsd)
      return {
        met: val >= target,
        currentValue: `${val.toFixed(2)} USD (CoinGecko)`,
        reason: `SOL price reached $${val.toFixed(2)} (target: $${target})`,
        proofUrl: 'https://www.coingecko.com/en/coins/solana',
        proofLabel: 'CoinGecko',
      }
    }
    default:
      throw new Error(`Unsupported Solana ecosystem condition_type: ${em.condition_type}`)
  }
}

// ─── MAIN RUN ─────────────────────────────────────────────────────────────────

async function main() {
  console.log('=== Sol Calls — Ecosystem State Resolver ===')
  console.log(`Time:         ${new Date().toISOString()}`)
  console.log(`Program ID:   ${SOL_CALLS_PROGRAM_ID}`)
  console.log(`Monitor RPC:  ${MAINNET_MONITOR_RPC}`)

  if (!RESOLVER_SECRET || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    console.error('❌ Missing required secrets: RESOLVER_PRIVATE_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY')
    process.exit(1)
  }

  const signer = await createSignerFromSecret(RESOLVER_SECRET)
  const rpc = createRpcClient()
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false },
  })
  console.log(`Resolver:     ${signer.address}\n`)

  const { data: watched, error: wErr } = await supabase
    .from('predictions_display')
    .select('id, title, status, deadline, no_deadline, eco_monitor')
    .not('eco_monitor', 'is', null)
    .in('status', ['open'])

  if (wErr) {
    console.error('❌ Supabase query failed:', wErr.message)
    process.exit(1)
  }

  if (!watched?.length) {
    console.log('No open predictions with eco_monitor enabled. Exiting cleanly.')
    return
  }

  console.log(`Watching ${watched.length} open ecosystem market(s):`)
  for (const m of watched) {
    console.log(`  - #${m.id}: "${m.title}" [${m.eco_monitor?.condition_type} >= ${m.eco_monitor?.threshold}]`)
  }
  console.log()

  let lockFailures = 0

  for (const market of watched) {
    const em = market.eco_monitor
    if (!em?.condition_type || !em?.threshold) continue

    console.log(`\n── Market #${market.id}: ${market.title} ──`)

    // Pre-check on-chain status first to avoid stale-DB lock reverts
    let onChainPred = null
    try {
      onChainPred = await fetchPredictionOnChain(rpc, market.id)
      if (onChainPred && onChainPred.statusNum >= 1) {
        const dbStatus = onChainPred.status
        console.log(`   Already ${dbStatus} on-chain — syncing Supabase DB & skipping tx`)
        await supabase.from('predictions_display').update({ status: dbStatus }).eq('id', market.id)
        continue
      }
    } catch (e) {
      console.warn(`   On-chain pre-check failed (proceeding): ${e.message}`)
    }

    // Deadline expiry auto-lock check
    const nowSec = Math.floor(Date.now() / 1000)
    if (onChainPred && onChainPred.deadline > 0 && nowSec >= onChainPred.deadline) {
      console.log(`   ⏰ Deadline passed on-chain — auto-locking Market #${market.id}...`)
      try {
        const txSig = await sendLockBettingTx(rpc, signer, market.id)
        console.log(`   🔒 Auto-locked! Tx: ${explorerTxUrl(txSig)}`)
        await supabase.from('predictions_display').update({ status: 'locked' }).eq('id', market.id)
        await supabase.from('x_monitor_logs').insert({
          prediction_id: market.id,
          handle: 'solana-mainnet',
          condition_type: 'deadline_expired',
          current_value: `Deadline passed at ${new Date(onChainPred.deadline * 1000).toISOString()}`,
          threshold: `Before ${new Date(onChainPred.deadline * 1000).toISOString()}`,
          triggered: true,
          action_taken: `Locked on deadline — tx: ${txSig}`,
          raw_data: { tx_hash: txSig },
          checked_at: new Date().toISOString(),
        })
      } catch (e) {
        lockFailures++
        console.error(`   ❌ Deadline auto-lock failed for #${market.id}: ${e.message}`)
      }
      continue
    }

    // Check ecosystem metric condition
    try {
      const result = await checkEcoCondition(em)
      console.log(`   Current: ${result.currentValue} | Met: ${result.met ? 'YES ✅' : 'NO'}`)

      let lockTx = null
      if (result.met) {
        console.log(`   TRIGGER FIRED — ${result.reason}`)
        try {
          lockTx = await sendLockBettingTx(rpc, signer, market.id)
          console.log(`   🔒 Market #${market.id} LOCKED! Tx: ${explorerTxUrl(lockTx)}`)
          const { error: uErr } = await supabase
            .from('predictions_display')
            .update({ status: 'locked' })
            .eq('id', market.id)
          if (uErr) console.warn(`   Supabase status update notice: ${uErr.message}`)
        } catch (lockErr) {
          lockFailures++
          console.error(`   ❌ lock_betting failed: ${lockErr.message}`)
          await supabase.from('x_monitor_logs').insert({
            prediction_id: market.id,
            handle: 'solana-mainnet',
            condition_type: em.condition_type,
            current_value: result.currentValue,
            threshold: String(em.threshold),
            triggered: false,
            action_taken: null,
            error: `Condition met, lock_betting failed: ${lockErr.message}`,
            checked_at: new Date().toISOString(),
          })
          continue
        }
      }

      const { error: logErr } = await supabase.from('x_monitor_logs').insert({
        prediction_id: market.id,
        handle: 'solana-mainnet',
        condition_type: em.condition_type,
        current_value: result.currentValue,
        threshold: String(em.threshold),
        triggered: result.met && Boolean(lockTx),
        action_taken: lockTx ? `Locked on-chain — tx: ${lockTx}` : null,
        raw_data: {
          reason: result.reason,
          proof_url: result.proofUrl,
          proof_label: result.proofLabel,
          ...(lockTx ? { tx_hash: lockTx } : {}),
        },
        checked_at: new Date().toISOString(),
      })
      if (logErr) console.warn(`   x_monitor_logs insert notice: ${logErr.message}`)

      await supabase
        .from('predictions_display')
        .update({
          eco_monitor: {
            ...em,
            last_value: result.currentValue,
            last_checked_at: new Date().toISOString(),
          },
        })
        .eq('id', market.id)
    } catch (err) {
      console.error(`   ❌ Monitor error on #${market.id}: ${err.message}`)
      await supabase.from('x_monitor_logs').insert({
        prediction_id: market.id,
        handle: 'solana-mainnet',
        condition_type: em.condition_type,
        current_value: null,
        threshold: String(em.threshold),
        triggered: false,
        action_taken: null,
        error: err.message,
        checked_at: new Date().toISOString(),
      })
    }

    await sleep(1000)
  }

  console.log('\n=== Ecosystem Resolver finished ===')
  if (lockFailures > 0) {
    console.error(`❌ ${lockFailures} lock attempt(s) failed during run.`)
    process.exit(1)
  }
}

main().catch(err => {
  console.error('\n💥 Fatal ecosystem resolver error:', err)
  process.exit(1)
})
