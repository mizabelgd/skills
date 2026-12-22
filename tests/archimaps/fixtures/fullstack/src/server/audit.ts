import type { Tx } from '@/db/client';
import { auditLog } from '@/db/schema';

// Takes the caller's transaction on purpose: the change and its record are saved together, or neither is.
export async function audit(tx: Tx, action: string, subjectId: string, actorId: string) {
  await tx.insert(auditLog).values({ action, subjectId, actorId });
}
