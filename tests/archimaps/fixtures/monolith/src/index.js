require('dotenv').config();
const express = require('express');
const booksRouter = require('./routes/books');

const app = express();
app.use(express.json());
app.use('/api', booksRouter);

app.get('/health', (req, res) => res.send('ok'));

app.listen(process.env.PORT || 3000);
