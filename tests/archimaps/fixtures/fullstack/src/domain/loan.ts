export const MAX_OPEN_LOANS = 3;
export const MAX_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;

export type ToolStatus = 'available' | 'on_loan' | 'retired';
type Request = { toolStatus: ToolStatus; openCount: number; days: number };
type Decision = { ok: true; dueAt: Date } | { ok: false; reason: 'unavailable' | 'too_many' | 'too_long' };

export function decideLoan(request: Request, now: Date): Decision {
  if (request.toolStatus !== 'available') return { ok: false, reason: 'unavailable' };
  if (request.openCount >= MAX_OPEN_LOANS) return { ok: false, reason: 'too_many' };
  if (request.days < 1 || request.days > MAX_DAYS) return { ok: false, reason: 'too_long' };
  return { ok: true, dueAt: new Date(now.getTime() + request.days * DAY) };
}

export const isLate = (loan: { dueAt: Date }, now: Date) => now > loan.dueAt;
