import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

const create = () => drizzle(postgres(process.env.DATABASE_URL!));
let db: ReturnType<typeof create> | undefined;

export const getDb = () => (db ??= create());
export type Tx = Pick<ReturnType<typeof getDb>, 'select' | 'insert' | 'update'>;
