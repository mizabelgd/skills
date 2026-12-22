import { and, isNull, lt } from 'drizzle-orm';
import { getDb } from '@/db/client';
import { loans } from '@/db/schema';
import { audit } from './audit';

export async function remindLateMembers(now = new Date()) {
  const late = await getDb().select().from(loans).where(and(isNull(loans.returnedAt), lt(loans.dueAt, now)));
  for (const loan of late) await audit(getDb(), 'loan.reminded', loan.id, loan.memberId);
  return late.length;
}
