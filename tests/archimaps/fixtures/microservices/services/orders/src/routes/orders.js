import { Router } from 'express';
import { formatMoney } from '@shopfront/shared';
import { pool } from '../db/pool.js';
import { publishOrderCreated } from '../events/publisher.js';

const router = Router();

router.get('/orders', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM orders');
  res.json(rows.map((o) => ({ ...o, total: formatMoney(o.total_cents) })));
});

router.post('/orders', async (req, res) => {
  const { rows } = await pool.query('INSERT INTO orders(total_cents) VALUES ($1) RETURNING *', [req.body.totalCents]);
  await publishOrderCreated(rows[0]);
  res.status(201).json(rows[0]);
});

router.get('/orders/:id', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [req.params.id]);
  res.json(rows[0]);
});

export default router;
