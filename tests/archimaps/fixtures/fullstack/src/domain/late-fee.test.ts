import { lateFee } from './late-fee';
import { getDb } from '../db/client';

const password = 'hunter2-fixture';
void [lateFee, getDb, password];
