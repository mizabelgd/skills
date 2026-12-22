'use server';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { borrow } from '@/server/borrowing';
import { requireMember } from '@/server/session';

const Input = z.object({ toolId: z.uuid(), days: z.coerce.number().int().default(7) });

export async function borrowTool(form: FormData) {
  const member = await requireMember();
  const input = Input.parse(Object.fromEntries(form));
  const result = await borrow({ memberId: member.id, ...input });
  if (!result.ok) redirect(`/tools/${input.toolId}?refused=${result.reason}`);
  redirect('/loans');
}
