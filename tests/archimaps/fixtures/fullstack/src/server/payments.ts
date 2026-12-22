export async function chargeFee(feeId: string, cents: number) {
  const response = await fetch('https://api.stripe.com/v1/payment_intents', {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.PAYMENTS_KEY}`, 'idempotency-key': `fee-${feeId}` },
    body: new URLSearchParams({ amount: String(cents), currency: 'eur' }),
  });
  if (!response.ok) throw new Error(`payment refused: ${response.status}`);
}
