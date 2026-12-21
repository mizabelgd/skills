const API_URL = import.meta.env.VITE_API_URL;

export async function listOrders() {
  const res = await fetch(`${API_URL}/api/orders`);
  return res.json();
}
