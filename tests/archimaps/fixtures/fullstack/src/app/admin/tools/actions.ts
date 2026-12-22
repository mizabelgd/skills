'use server';
import { retire } from '@/server/catalog';
import { requireAdmin } from '@/server/session';

export async function retireTool(toolId: string) {
  const admin = await requireAdmin();
  await retire(toolId, admin.id);
}
