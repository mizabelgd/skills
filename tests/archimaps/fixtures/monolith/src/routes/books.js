const express = require('express');
const bookService = require('../services/bookService');

const router = express.Router();

router.get('/books', async (req, res) => res.json(await bookService.list()));
router.post('/books', async (req, res) => res.status(201).json(await bookService.create(req.body)));

module.exports = router;
