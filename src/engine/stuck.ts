/** A trade whose outcome is unknown. Older saved grids have only side and at. */
export type Pending = { side: string; at: number; reason?: string; txids?: string[]; amount?: string };

export function stuckText(name: string, p: Pending): string {
  const when = new Date(p.at).toLocaleString('en-US', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const sent = p.txids ?? [];
  return [
    `⚠️ ${name} is paused: a ${p.side} may or may not have been sent.`,
    `When: ${when}`,
    ...(p.amount ? [`Trying to ${p.side}: ${p.amount}`] : []),
    `Error: ${p.reason?.slice(0, 500) ?? 'not recorded'}`,
    sent.length ? `Sent before the error:\n${sent.join('\n')}` : 'No transaction ID was returned.',
    '',
    '/resume will not restart it, so the same trade is not sent twice.',
    `1. Check your wallet on ToknSight for this ${p.side}.`,
    `2. If it was NOT made, send /restart to keep the tokens and set a new range.`,
    '3. If it was made, send /stop and pick this grid.',
  ].join('\n');
}
