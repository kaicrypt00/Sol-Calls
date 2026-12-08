// Sol Calls — Sol Agent Autonomous Betting Script
// Runs daily at 8:00 AM UTC via GitHub Actions (workflow: agent-bet.yml).
// Places 2 USDC per bet on eligible open market(s) (earliest deadline first).
// Supports Gemini API (GEMINI_API_KEY) with deterministic crowd-odds heuristic fallback.

import { createClient } from '@supabase/supabase-js'
import {
  SOL_CALLS_PROGRAM_ID,
  createRpcClient,
  createSignerFromSecret,
  explorerTxUrl,
  fetchBetOnChain,
  fetchPredictionOnChain,
  fetchUsdcBalanceRaw,
  parseUsdcToRaw,
  rawToUsdcNumber,
  sendPlaceBetTx,
} from './solana-program.js'

const AGENT_NAME = 'Sol Agent'
const BET_AMOUNT_USDC = process.env.AGENT_BET_USDC || '2'
const BETS_PER_RUN = Math.max(1, parseInt(process.env.BETS_PER_RUN || '1', 10) || 1)
const AGENT_PFP_FALLBACK = '/agent-pfp.svg'

const AGENT_SECRET = process.env.AGENT_PRIVATE_KEY || process.env.AGENT_WALLET_KEY
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || ''
const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_SERVICE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY

const SIDE = { YES: 1, NO: 2 }

// ─── AI DECISION ENGINE ───────────────────────────────────────────────────────

async function getAIDecision(market) {
  const yesPool = parseFloat(market.yes_pool || 0)
  const noPool = parseFloat(market.no_pool || 0)
  const total = yesPool + noPool
  const yesPct = total > 0 ? ((yesPool / total) * 100).toFixed(1) : '50.0'
  const noPct = total > 0 ? ((noPool / total) * 100).toFixed(1) : '50.0'
  const deadline = market.no_deadline
    ? 'No deadline'
    : new Date(market.deadline).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

  const prompt =
    `You are Sol Agent, an autonomous AI prediction market trader on Sol Calls (Solana).\n` +
    `Analyze this prediction market:\n\n` +
    `Market: "${market.title}"\n` +
    `Description: "${market.description || 'No description provided.'}"\n` +
    `Current pool odds: ${yesPct}% YES (${yesPool} USDC), ${noPct}% NO (${noPool} USDC)\n` +
    `Deadline: ${deadline}\n\n` +
    `Evaluate market probability and odds.\n` +
    `Respond with strictly one word: YES or NO`

  // 1. Optional Google Gemini REST API
  if (GEMINI_API_KEY) {
    for (const model of ['gemini-2.5-flash', 'gemini-2.0-flash']) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { maxOutputTokens: 10, temperature: 0.2 },
            }),
            signal: AbortSignal.timeout(20_000),
          },
        )
        if (res.ok) {
          const data = await res.json()
          const raw = (data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim().toUpperCase()
          const match = raw.match(/^\W*(YES|NO)\b/)
          if (match?.[1] === 'YES' || match?.[1] === 'NO') {
            console.log(`🤖 AI decision from Gemini [${model}]: ${match[1]}`)
            return match[1]
          }
        }
      } catch (e) {
        console.warn(`⚠️ Gemini [${model}] notice: ${e.message}`)
      }
    }
  }

  // 2. Deterministic heuristic fallback
  console.log('📊 Gemini unavailable or no key set — using crowd-odds heuristic decision.')
  if (yesPool > noPool * 1.3) return 'YES'
  if (noPool > yesPool * 1.3) return 'NO'
  return yesPool <= noPool ? 'YES' : 'NO'
}

// ─── MAIN RUN ─────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n🤖 ${AGENT_NAME} — Autonomous Bet Run`)
  console.log(`   Program ID: ${SOL_CALLS_PROGRAM_ID}`)

  if (!AGENT_SECRET || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    console.error('❌ Missing required secrets: AGENT_PRIVATE_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY')
    process.exit(1)
  }

  const signer = await createSignerFromSecret(AGENT_SECRET)
  const rpc = createRpcClient()
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false },
  })
  const wallet = signer.address // Exact Base58

  console.log(`   Wallet:     ${wallet}`)
  console.log(`   Bet size:   ${BET_AMOUNT_USDC} USDC (max ${BETS_PER_RUN} bet(s) per run)\n`)

  // 1. Check SOL & USDC balances
  const [solBalResp, usdcState] = await Promise.all([
    rpc.getBalance(wallet).send(),
    fetchUsdcBalanceRaw(rpc, wallet),
  ])
  const solLamports = BigInt(solBalResp?.value ?? 0n)
  const solBalance = Number(solLamports) / 1e9
  console.log(`⛽ Native SOL Balance: ${solBalance.toFixed(4)} SOL`)
  if (solLamports < 5_000_000n) {
    console.error(`❌ Insufficient SOL (${solBalance.toFixed(4)} < 0.005 SOL) for rent & tx fees.`)
    process.exit(1)
  }

  const rawBetPerMarket = parseUsdcToRaw(BET_AMOUNT_USDC)
  const betAmtNum = parseFloat(BET_AMOUNT_USDC)
  const usdcBalance = rawToUsdcNumber(usdcState.balanceRaw)
  console.log(`💰 USDC Balance:       ${usdcBalance.toFixed(4)} USDC`)

  if (usdcState.balanceRaw < rawBetPerMarket) {
    console.error(`❌ Insufficient USDC (${usdcBalance.toFixed(4)} < ${betAmtNum}). Fund ${wallet}.`)
    process.exit(1)
  }

  // Fetch Sol Agent profile PFP URL if stored
  const { data: profRow } = await supabase
    .from('profiles')
    .select('pfp_url')
    .eq('wallet_address', wallet)
    .maybeSingle()
  const agentPfpUrl = profRow?.pfp_url || AGENT_PFP_FALLBACK

  // 2. Fetch open markets ordered by earliest deadline
  const { data: markets, error: mErr } = await supabase
    .from('predictions_display')
    .select('id, title, description, status, yes_pool, no_pool, deadline, no_deadline')
    .eq('status', 'open')
    .order('deadline', { ascending: true })
    .limit(30)

  if (mErr) {
    console.error(`❌ Supabase query error: ${mErr.message}`)
    process.exit(1)
  }
  if (!markets?.length) {
    console.log('✓ No open markets found. Exiting.')
    return
  }

  // 3. Filter already-betted markets (Supabase + on-chain PDA dual check)
  const { data: existingBets } = await supabase
    .from('bets')
    .select('prediction_id')
    .eq('wallet_address', wallet)
  const supabaseBettedIds = new Set((existingBets || []).map(b => String(b.prediction_id)))

  const nowSec = Math.floor(Date.now() / 1000)
  const eligible = []

  for (const m of markets) {
    if (supabaseBettedIds.has(String(m.id))) {
      console.log(`   ⏭  Market #${m.id} — already in Supabase bets`)
      continue
    }

    const onChainPred = await fetchPredictionOnChain(rpc, m.id)
    if (!onChainPred) {
      console.log(`   ⏭  Market #${m.id} — Prediction PDA missing on-chain`)
      continue
    }
    if (onChainPred.statusNum !== 0) {
      console.log(`   ⏭  Market #${m.id} — status on-chain is ${onChainPred.status}`)
      await supabase.from('predictions_display').update({ status: onChainPred.status }).eq('id', m.id)
      continue
    }
    if (onChainPred.deadline > 0 && nowSec >= onChainPred.deadline) {
      console.log(`   ⏭  Market #${m.id} — deadline passed`)
      continue
    }

    // On-chain Bet PDA check (protects against duplicate calls if Supabase was out of sync)
    const onChainBet = await fetchBetOnChain(rpc, m.id, wallet)
    if (onChainBet && onChainBet.amountRaw > 0n) {
      console.log(`   ⏭  Market #${m.id} — Bet PDA already exists on-chain; backfilling Supabase`)
      await supabase.from('bets').upsert({
        prediction_id: m.id,
        wallet_address: wallet,
        side: onChainBet.side === 1 ? 'YES' : 'NO',
        amount: rawToUsdcNumber(onChainBet.amountRaw),
        result: 'pending',
        payout: 0,
        tx_hash: 'backfilled-from-chain',
      }, { onConflict: 'prediction_id,wallet_address', ignoreDuplicates: true })
      continue
    }

    eligible.push(m)
    console.log(`   ✅ Market #${m.id} — eligible`)
  }

  console.log(`\n📊 Eligible new markets: ${eligible.length}`)
  if (!eligible.length) {
    console.log(`✓ All open markets already called by ${AGENT_NAME}. Done.`)
    return
  }

  // 4. Execute up to BETS_PER_RUN bets (within available USDC balance)
  let remainingRaw = usdcState.balanceRaw
  const maxBets = Math.min(BETS_PER_RUN, eligible.length)

  for (let i = 0; i < maxBets; i++) {
    if (remainingRaw < rawBetPerMarket) {
      console.log(`⚠️ Remaining USDC below ${BET_AMOUNT_USDC} USDC — stopping batch.`)
      break
    }

    const targetMarket = eligible[i]
    console.log(`\n🎯 Target Market #${targetMarket.id}: "${targetMarket.title}"`)

    const decision = await getAIDecision(targetMarket)
    const sideNum = decision === 'YES' ? SIDE.YES : SIDE.NO
    console.log(`🤖 ${AGENT_NAME} Decision: ${decision} (${BET_AMOUNT_USDC} USDC)`)

    const txSig = await sendPlaceBetTx(rpc, signer, {
      predictionId: targetMarket.id,
      side: sideNum,
      amountRaw: rawBetPerMarket,
      includeCreateAta: !usdcState.exists && i === 0,
    })
    remainingRaw -= rawBetPerMarket

    console.log(`✅ Bet confirmed! Tx: ${explorerTxUrl(txSig)}`)

    const timestamp = new Date().toISOString()
    const { error: betErr } = await supabase.from('bets').upsert({
      prediction_id: targetMarket.id,
      wallet_address: wallet,
      side: decision,
      amount: betAmtNum,
      result: 'pending',
      payout: 0,
      tx_hash: txSig,
      created_at: timestamp,
    }, { onConflict: 'prediction_id,wallet_address' })
    if (betErr) {
      throw new Error(`bets upsert FAILED after confirmed tx ${txSig}: ${betErr.message}`)
    }

    // Recompute leaderboard deterministically
    const { data: betRows } = await supabase
      .from('bets')
      .select('amount, result, payout')
      .eq('wallet_address', wallet)

    let totalCalls = 0
    let wins = 0
    let losses = 0
    let totalVolume = 0
    let totalPnl = 0
    for (const b of betRows ?? []) {
      const amt = Number(b.amount ?? 0)
      const pay = Number(b.payout ?? 0)
      totalCalls += 1
      totalVolume += amt
      if (b.result === 'won') {
        wins += 1
        totalPnl += Math.max(0, pay) - amt
      } else if (b.result === 'lost') {
        losses += 1
        totalPnl -= amt
      }
    }
    const settled = wins + losses
    const winRate = settled > 0 ? Number(((wins / settled) * 100).toFixed(2)) : 0

    await supabase.from('leaderboard').upsert({
      wallet_address: wallet,
      name: AGENT_NAME,
      pfp_url: agentPfpUrl,
      total_calls: totalCalls,
      wins,
      losses,
      win_rate: winRate,
      total_pnl: Number(totalPnl.toFixed(6)),
      total_volume: Number(totalVolume.toFixed(6)),
      is_agent: true,
      updated_at: timestamp,
    }, { onConflict: 'wallet_address' })

    // Sync pools directly from authoritative on-chain Prediction PDA
    const updatedPred = await fetchPredictionOnChain(rpc, targetMarket.id).catch(() => null)
    const poolUpdate = updatedPred
      ? {
          yes_pool: rawToUsdcNumber(updatedPred.yesPoolRaw),
          no_pool: rawToUsdcNumber(updatedPred.noPoolRaw),
        }
      : decision === 'YES'
        ? { yes_pool: parseFloat(targetMarket.yes_pool || 0) + betAmtNum }
        : { no_pool: parseFloat(targetMarket.no_pool || 0) + betAmtNum }

    await supabase.from('predictions_display').update(poolUpdate).eq('id', targetMarket.id)

    await supabase
      .from('wallet_transactions')
      .insert({
        wallet_address: wallet,
        type: 'bet',
        label: `Called ${BET_AMOUNT_USDC} USDC ${decision} — "${targetMarket.title.slice(0, 40)}..."`,
        amount: betAmtNum,
        tx_hash: txSig,
        created_at: timestamp,
      })
      .then(({ error }) => {
        if (error) console.warn(`⚠️ wallet_transactions notice: ${error.message}`)
      })
  }

  console.log(`\n🏁 ${AGENT_NAME} bet run complete!`)
}

main().catch(err => {
  console.error('\n💥 Fatal Sol Agent error:', err.message)
  process.exit(1)
})
