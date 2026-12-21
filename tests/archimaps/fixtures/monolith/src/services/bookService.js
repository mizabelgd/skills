const db = require('../db');

async function list() {
  const { rows } = await db.query('SELECT id, title FROM books');
  return rows;
}

async function create(book) {
  const { rows } = await db.query('INSERT INTO books(title) VALUES ($1) RETURNING id', [book.title]);
  return rows[0];
}

module.exports = { list, create };
