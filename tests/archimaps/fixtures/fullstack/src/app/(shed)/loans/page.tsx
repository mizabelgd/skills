import { openLoans } from '@/server/catalog';
import { requireMember } from '@/server/session';
import { LoanCard } from '@/ui/loan-card';
import { returnTool } from './actions';

export default async function LoansPage() {
  const member = await requireMember();
  const loans = await openLoans(member.id);
  return loans.map((loan) => <LoanCard key={loan.id} loan={loan} onReturn={returnTool} />);
}
