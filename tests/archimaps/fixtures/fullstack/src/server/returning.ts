import { and, eq, isNull } from 'drizzle-orm';
import { getDb } from '@/db/client';
import { fees, loans, tools } from '@/db/schema';
import { lateFee } from '@/domain/late-fee';
import { audit } from './audit';
import { chargeFee } from './payments';

export async function giveBack(input: { loanId: string; memberId: string }, now = new Date()) {
  const fee = await getDb().transaction(async (tx) => {
    const [loan] = await tx
      .update(loans)
      .set({ returnedAt: now })
      .where(and(eq(loans.id, input.loanId), eq(loans.memberId, input.memberId), isNull(loans.returnedAt)))
      .returning();
    if (!loan) return null;
    await tx.update(tools).set({ status: 'available' }).where(eq(tools.id, loan.toolId));
    await audit(tx, 'loan.closed', loan.id, input.memberId);

    const cents = lateFee(loan.dueAt, now);
    if (!cents) return null;
    const [row] = await tx.insert(fees).values({ loanId: loan.id, cents }).returning();
    return row;
  });
  // Charged after the commit: a payment outage never keeps a tool on loan.
  if (fee) await chargeFee(fee.id, fee.cents);
}
