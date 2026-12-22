'use server';
import { revalidatePath } from 'next/cache';
import { giveBack } from '@/server/returning';
import { requireMember } from '@/server/session';

export async function returnTool(loanId: string) {
  const member = await requireMember();
  await giveBack({ loanId, memberId: member.id });
  revalidatePath('/loans');
}
