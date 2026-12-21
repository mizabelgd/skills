import { useEffect, useState } from 'react';
import { fetchBooks } from './api';

export default function App() {
  const [books, setBooks] = useState([]);
  useEffect(() => { fetchBooks().then(setBooks); }, []);
  return <ul>{books.map((b) => <li key={b.id}>{b.title}</li>)}</ul>;
}
