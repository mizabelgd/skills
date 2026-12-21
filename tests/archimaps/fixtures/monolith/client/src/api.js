export async function fetchBooks() {
  const res = await fetch('/api/books');
  return res.json();
}
