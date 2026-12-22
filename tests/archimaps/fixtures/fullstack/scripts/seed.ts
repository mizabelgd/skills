import { getDb } from '../src/db/client';
import { tools } from '../src/db/schema';

await getDb().insert(tools).values([{ name: 'Drill' }, { name: 'Ladder' }]);
