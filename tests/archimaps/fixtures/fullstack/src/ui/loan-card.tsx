import { isLate } from '@/domain/loan';
import { Button } from './button';

type Props = { loan: { id: string; dueAt: Date }; onReturn: (id: string) => Promise<void> };

export const LoanCard = ({ loan, onReturn }: Props) => (
  <form action={onReturn.bind(null, loan.id)}>
    {isLate(loan, new Date()) ? 'Late' : 'On time'} <Button>Return</Button>
  </form>
);
