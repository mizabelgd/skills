import { and, count, eq, isNull, ne } from 'drizzle-orm';
import { getDb, type Tx } from '@/db/client';
import { loans, tools } from '@/db/schema';
import { audit } from './audit';

export const listTools = () => getDb().select().from(tools).where(ne(tools.status, 'retired'));

export async function getTool(id: string) {
  const [tool] = await getDb().select().from(tools).where(eq(tools.id, id));
  return tool;
}

export const openLoans = (memberId: string) => getDb().select().from(loans).where(and(eq(loans.memberId, memberId), isNull(loans.returnedAt)));

export async function openLoanCount(tx: Tx, memberId: string) {
  const [row] = await tx.select({ n: count() }).from(loans).where(and(eq(loans.memberId, memberId), isNull(loans.returnedAt)));
  return row.n;
}

export async function retire(toolId: string, adminId: string) {
  await getDb().transaction(async (tx) => {
    await tx.update(tools).set({ status: 'retired' }).where(and(eq(tools.id, toolId), eq(tools.status, 'available')));
    await audit(tx, 'tool.retired', toolId, adminId);
  });
}
