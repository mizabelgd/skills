import { isLate } from './loan';

const CENTS_PER_DAY = 150;
const CAP_CENTS = 3000;

export function lateFee(dueAt: Date, returnedAt: Date): number {
  if (!isLate({ dueAt }, returnedAt)) return 0;
  const days = Math.ceil((returnedAt.getTime() - dueAt.getTime()) / 86_400_000);
  return Math.min(days * CENTS_PER_DAY, CAP_CENTS);
}
