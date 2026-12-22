import { eq } from 'drizzle-orm';
import { getDb } from '@/db/client';
import { loans, tools } from '@/db/schema';
import { decideLoan } from '@/domain/loan';
import { audit } from './audit';
import { openLoanCount } from './catalog';

export async function borrow(input: { memberId: string; toolId: string; days: number }, now = new Date()) {
  return getDb().transaction(async (tx) => {
    // Lock the tool so two people borrowing at once are answered one after the other.
    const [tool] = await tx.select().from(tools).where(eq(tools.id, input.toolId)).for('update');
    const openCount = await openLoanCount(tx, input.memberId);

    const decision = decideLoan({ toolStatus: tool.status, openCount, days: input.days }, now);
    if (!decision.ok) return decision;

    const [loan] = await tx.insert(loans).values({ toolId: tool.id, memberId: input.memberId, dueAt: decision.dueAt }).returning();
    await tx.update(tools).set({ status: 'on_loan' }).where(eq(tools.id, tool.id));
    await audit(tx, 'loan.opened', loan.id, input.memberId);
    return { ok: true as const, loanId: loan.id };
  });
}
