import { listTools } from '@/server/catalog';
import { requireAdmin } from '@/server/session';
import { retireTool } from './actions';

export default async function AdminToolsPage() {
  await requireAdmin();
  const tools = await listTools();
  return tools.map((tool) => <button key={tool.id} formAction={retireTool.bind(null, tool.id)}>Retire {tool.name}</button>);
}
