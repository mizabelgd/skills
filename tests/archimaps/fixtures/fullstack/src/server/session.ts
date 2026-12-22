import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { getDb } from '@/db/client';
import { members, sessions } from '@/db/schema';

export async function requireMember() {
  const token = (await cookies()).get('session')?.value ?? '';
  const [row] = await getDb().select({ member: members }).from(sessions).innerJoin(members, eq(members.id, sessions.memberId)).where(eq(sessions.id, token));
  if (!row) redirect('/sign-in');
  return row.member;
}

export async function requireAdmin() {
  const member = await requireMember();
  if (member.role !== 'admin') redirect('/tools');
  return member;
}
