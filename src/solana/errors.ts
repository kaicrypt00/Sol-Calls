import {
  SOLANA_ERROR__BLOCK_HEIGHT_EXCEEDED,
  SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM,
  SOLANA_ERROR__INSTRUCTION_ERROR__INSUFFICIENT_FUNDS,
  isSolanaError,
} from '@solana/kit'

/**
 * Production-safe map of all custom Anchor error codes from `sol_calls` (6000..6034).
 */
const SOL_CALLS_CUSTOM_ERRORS: Record<number, string> = {
  6000: 'Unauthorized: connected wallet is not a program admin.',
  6001: 'Unauthorized: signer is not an admin or resolver.',
  6002: 'Invalid USDC mint decimals; expected 6.',
  6003: 'Invalid treasury address.',
  6004: 'Invalid resolver address.',
  6005: 'Resolver address cannot be an admin.',
  6006: 'Title is required.',
  6007: 'Title exceeds 120 bytes.',
  6008: 'Description is required.',
  6009: 'Description exceeds 1000 bytes.',
  6010: 'Banner URL exceeds 200 bytes.',
  6011: 'Deadline must be in the future.',
  6012: 'New deadline must be later than current deadline.',
  6013: 'Market is already settled.',
  6014: 'Can only lock an open market.',
  6015: 'Can only unlock a locked market.',
  6016: 'Lock betting or wait until deadline before declaring a winner.',
  6017: 'Invalid side; must be YES or NO.',
  6018: 'Minimum call amount is 0.1 USDC.',
  6019: 'Calling is closed for this market.',
  6020: 'Market deadline has passed.',
  6021: 'Market is not settled yet.',
  6022: 'Market is not refunded.',
  6023: 'Winnings or refund already claimed.',
  6024: 'You are on the losing side.',
  6025: 'Nothing to claim.',
  6026: 'Duplicate mutable token account provided.',
  6027: 'Profile name is required.',
  6028: 'Profile name exceeds 32 bytes.',
  6029: 'Bio exceeds 160 bytes.',
  6030: 'Profile picture hash exceeds 64 bytes.',
  6031: 'X username exceeds 32 bytes.',
  6032: 'Invalid badge ID.',
  6033: 'Not enough calls placed yet to mint this badge.',
  6034: 'Arithmetic overflow.',
}

function collectErrorStrings(err: unknown, seen = new Set<unknown>()): string[] {
  if (!err || seen.has(err)) return []
  seen.add(err)
  if (typeof err === 'string') return [err]
  if (typeof err === 'number' || typeof err === 'boolean' || typeof err === 'bigint') return [String(err)]
  if (typeof err !== 'object') return []

  const out: string[] = []
  const rec = err as Record<string, unknown>
  if (typeof rec.message === 'string') out.push(rec.message)
  if (rec.cause) out.push(...collectErrorStrings(rec.cause, seen))
  if (rec.context && typeof rec.context === 'object') {
    const ctx = rec.context as Record<string, unknown>
    if (typeof ctx.code === 'number' && SOL_CALLS_CUSTOM_ERRORS[ctx.code]) {
      out.unshift(SOL_CALLS_CUSTOM_ERRORS[ctx.code])
    }
    if (Array.isArray(ctx.logs)) {
      for (const line of ctx.logs) {
        if (typeof line === 'string') out.push(line)
      }
    }
  }
  return out
}

function extractCustomErrorCode(err: unknown): number | null {
  if (isSolanaError(err, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM)) {
    const code = (err.context as { code?: unknown } | undefined)?.code
    if (typeof code === 'number') return code
  }
  const combined = collectErrorStrings(err).join('\n')
  const numMatch = combined.match(/Error Number:\s*(\d+)/i)
  if (numMatch?.[1]) return Number(numMatch[1])
  const hexMatch = combined.match(/custom program error:\s*0x([0-9a-f]+)/i)
  if (hexMatch?.[1]) return parseInt(hexMatch[1], 16)
  return null
}

/**
 * Turns any @solana/kit / Wallet Standard / RPC / Anchor error into clean user-facing text.
 */
export function formatSolanaError(err: unknown): string {
  const customCode = extractCustomErrorCode(err)
  if (customCode !== null && SOL_CALLS_CUSTOM_ERRORS[customCode]) {
    return SOL_CALLS_CUSTOM_ERRORS[customCode]
  }

  if (isSolanaError(err, SOLANA_ERROR__BLOCK_HEIGHT_EXCEEDED)) {
    return 'Transaction expired before confirming. Please try again.'
  }
  if (isSolanaError(err, SOLANA_ERROR__INSTRUCTION_ERROR__INSUFFICIENT_FUNDS)) {
    return 'Insufficient SOL balance for network fees.'
  }

  const combined = collectErrorStrings(err).join(' ')
  const lower = combined.toLowerCase()

  if (lower.includes('user rejected') || lower.includes('rejected the request') || lower.includes('cancelled') || lower.includes('canceled')) {
    return 'Transaction was cancelled.'
  }
  if (lower.includes('insufficient funds for rent')) {
    return 'Session wallet needs a small SOL balance for network fees.'
  }
  if (lower.includes('insufficient funds') || lower.includes('insufficient lamports') || lower.includes('attempt to debit an account')) {
    return 'Insufficient SOL or USDC balance.'
  }
  if (lower.includes('already in use')) {
    return 'This on-chain account already exists (call or profile already recorded).'
  }
  if (lower.includes('blockhash not found') || lower.includes('block height exceeded')) {
    return 'Network blockhash expired. Please retry.'
  }
  if (lower.includes('supported transaction versions') || lower.includes('version 1')) {
    return 'Your connected wallet does not support this transaction format yet.'
  }

  const anchorMsgMatch = combined.match(/Error Message:\s*([^.\n]+(?:\.)?)/i)
  if (anchorMsgMatch?.[1]) {
    return anchorMsgMatch[1].trim()
  }

  const first = collectErrorStrings(err)[0]
  return (first || 'Solana transaction failed').slice(0, 140)
}
