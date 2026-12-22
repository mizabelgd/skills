import { eq } from 'drizzle-orm';
import { getDb } from '../src/db/client';
import { members } from '../src/db/schema';

await getDb().update(members).set({ role: 'admin' }).where(eq(members.email, process.argv[2]));
