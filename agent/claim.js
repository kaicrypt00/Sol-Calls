// Sol Calls — Sol Agent Automated Claim Script
// Triggered daily at 8:00 PM UTC via GitHub Actions (workflow: agent-claim.yml).
// Scans pending bets for Sol Agent and automatically settles won/lost/refunded markets on-chain + Supabase.

import { createClient } from '@supabase/supabase-js'
import {
  computeClaimableNetRaw,
  createRpcClient,
  createSignerFromSecret,
  explorerTxUrl,
  fetchBetOnChain,
  fetchConfigOnChain,
  fetchPredictionOnChain,
  fetchUsdcBalanceRaw,
  rawToUsdcNumber,
  sendClaimRefundTx,
  sendClaimWinningsTx,
} from './solana-program.js'

const AGENT_NAME = 'Sol Agent'
const AGENT_PFP_FALLBACK = '/agent-pfp.svg'

const AGENT_SECRET = process.env.AGENT_PRIVATE_KEY || process.env.AGENT_WALLET_KEY
const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_SERVICE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY

async function recomputeLeaderboard(supabase, wallet, agentPfpUrl) {
  const { data: betRows, error } = await supabase
    .from('bets')
    .select('amount, result, payout')
    .eq('wallet_address', wallet)
  if (error) return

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
    total_volume: Number(totalVolume.toFixed(6)),
    total_pnl: Number(totalPnl.toFixed(6)),
    is_agent: true,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'wallet_address' })
}

async function checkAndClaim({ rpc, signer, supabase, config, usdcExists, bet, wallet, agentPfpUrl }) {
  const { data: market } = await supabase
    .from('predictions_display')
    .select('status, title')
    .eq('id', bet.prediction_id)
    .maybeSingle()

  if (!market) {
    console.log(`⚠️ Market #${bet.prediction_id} not found in DB. Skipping.`)
    return
  }

  const onChainPred = await fetchPredictionOnChain(rpc, bet.prediction_id)
  if (!onChainPred) {
    console.log(`⚠️ Prediction #${bet.prediction_id} missing on-chain. Skipping.`)
    return
  }

  let effectiveStatus = market.status
  if (onChainPred.statusNum >= 2 && onChainPred.status !== effectiveStatus) {
    effectiveStatus = onChainPred.status
    await supabase
      .from('predictions_display')
      .update({
        status: effectiveStatus,
        winner: onChainPred.statusNum === 2 ? 'YES' : onChainPred.statusNum === 3 ? 'NO' : null,
        yes_pool: rawToUsdcNumber(onChainPred.yesPoolRaw),
        no_pool: rawToUsdcNumber(onChainPred.noPoolRaw),
        settled_at: new Date().toISOString(),
      })
      .eq('id', bet.prediction_id)
    console.log(`🔄 Synced settlement (${effectiveStatus}) for market #${bet.prediction_id}`)
  }

  const isSettled = effectiveStatus === 'yes_wins' || effectiveStatus === 'no_wins'
  const isRefunded = effectiveStatus === 'refunded'

  if (!isSettled && !isRefunded) {
    console.log(`⏳ Market #${bet.prediction_id} ("${market.title.slice(0, 35)}..."): status=${effectiveStatus}`)
    return
  }

  const onChainBet = await fetchBetOnChain(rpc, bet.prediction_id, wallet)
  if (!onChainBet || onChainBet.amountRaw === 0n) {
    console.log(`⚠️ No Bet PDA found on-chain for market #${bet.prediction_id}.`)
    return
  }

  const betAmt = rawToUsdcNumber(onChainBet.amountRaw)

  if (onChainBet.claimed) {
    const healedPayout = isRefunded
      ? betAmt
      : rawToUsdcNumber(
          computeClaimableNetRaw({
            betAmountRaw: onChainBet.amountRaw,
            yesPoolRaw: onChainPred.yesPoolRaw,
            noPoolRaw: onChainPred.noPoolRaw,
            statusNum: onChainPred.statusNum,
          }),
        )

    await supabase
      .from('bets')
      .update({ result: isRefunded ? 'refunded' : 'won', payout: healedPayout })
      .eq('prediction_id', bet.prediction_id)
      .eq('wallet_address', wallet)
    await recomputeLeaderboard(supabase, wallet, agentPfpUrl)
    console.log(`✓ "${market.title.slice(0, 35)}...": already claimed on-chain (payout=${healedPayout.toFixed(2)} USDC)`)
    return
  }

  if (isRefunded) {
    console.log(`↩️ "${market.title.slice(0, 35)}...": claiming ${betAmt.toFixed(2)} USDC refund...`)
    const txSig = await sendClaimRefundTx(rpc, signer, {
      predictionId: bet.prediction_id,
      includeCreateAta: !usdcExists,
    })
    console.log(`✅ Refund claimed! Tx: ${explorerTxUrl(txSig)}`)

    await supabase
      .from('bets')
      .update({ result: 'refunded', payout: betAmt })
      .eq('prediction_id', bet.prediction_id)
      .eq('wallet_address', wallet)
    await recomputeLeaderboard(supabase, wallet, agentPfpUrl)
    await supabase.from('wallet_transactions').insert({
      wallet_address: wallet,
      type: 'refund',
      label: `Claimed refund — ${market.title.slice(0, 40)}`,
      amount: betAmt,
      tx_hash: txSig,
      created_at: new Date().toISOString(),
    })
    return
  }

  const winningSide = effectiveStatus === 'yes_wins' ? 1 : 2
  if (onChainBet.side !== winningSide) {
    await supabase
      .from('bets')
      .update({ result: 'lost', payout: 0 })
      .eq('prediction_id', bet.prediction_id)
      .eq('wallet_address', wallet)
    await recomputeLeaderboard(supabase, wallet, agentPfpUrl)
    console.log(`📉 "${market.title.slice(0, 35)}...": LOST (${betAmt} USDC)`)
    return
  }

  const netRaw = computeClaimableNetRaw({
    betAmountRaw: onChainBet.amountRaw,
    yesPoolRaw: onChainPred.yesPoolRaw,
    noPoolRaw: onChainPred.noPoolRaw,
    statusNum: onChainPred.statusNum,
  })
  if (netRaw === 0n) {
    console.log(`⚠️ "${market.title.slice(0, 35)}...": 0 claimable.`)
    return
  }

  const payout = rawToUsdcNumber(netRaw)
  console.log(`🏆 "${market.title.slice(0, 35)}...": WON! Claiming ${payout.toFixed(4)} USDC...`)
  const txSig = await sendClaimWinningsTx(rpc, signer, {
    predictionId: bet.prediction_id,
    treasuryAddress: config.treasury,
    includeCreateAta: !usdcExists,
  })
  console.log(`✅ Winnings claimed! Tx: ${explorerTxUrl(txSig)}`)

  await supabase
    .from('bets')
    .update({ result: 'won', payout })
    .eq('prediction_id', bet.prediction_id)
    .eq('wallet_address', wallet)
  await recomputeLeaderboard(supabase, wallet, agentPfpUrl)

  await supabase.from('wallet_transactions').insert({
    wallet_address: wallet,
    type: 'claim',
    label: `Claimed ${payout.toFixed(2)} USDC winnings — ${market.title.slice(0, 40)}`,
    amount: payout,
    tx_hash: txSig,
    created_at: new Date().toISOString(),
  })
}

async function main() {
  if (!AGENT_SECRET || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    console.error('❌ Missing required secrets: AGENT_PRIVATE_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY')
    process.exit(1)
  }

  const signer = await createSignerFromSecret(AGENT_SECRET)
  const rpc = createRpcClient()
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false },
  })
  const wallet = signer.address

  console.log(`\n🤖 ${AGENT_NAME} — Claim Run`)
  console.log(`   Wallet: ${wallet}\n`)

  const [{ data: pending, error }, { data: profRow }, config, usdcState] = await Promise.all([
    supabase.from('bets').select('prediction_id, side, amount, result').eq('wallet_address', wallet).eq('result', 'pending'),
    supabase.from('profiles').select('pfp_url').eq('wallet_address', wallet).maybeSingle(),
    fetchConfigOnChain(rpc),
    fetchUsdcBalanceRaw(rpc, wallet),
  ])

  if (error) {
    console.error('❌ Supabase error fetching pending bets:', error.message)
    process.exit(1)
  }

  if (!pending?.length) {
    console.log('✓ No pending bets. Nothing to claim.')
    return
  }

  const agentPfpUrl = profRow?.pfp_url || AGENT_PFP_FALLBACK
  console.log(`📋 Checking ${pending.length} pending bet(s)...\n`)

  for (const bet of pending) {
    try {
      await checkAndClaim({
        rpc,
        signer,
        supabase,
        config,
        usdcExists: usdcState.exists,
        bet,
        wallet,
        agentPfpUrl,
      })
      await new Promise(r => setTimeout(r, 1200))
    } catch (err) {
      console.error(`❌ Error on market #${bet.prediction_id}: ${err.message}`)
    }
  }

  console.log(`\n🏁 ${AGENT_NAME} claim run complete.`)
}

main().catch(err => {
  console.error('\n💥 Claim fatal error:', err.message)
  process.exit(1)
})
