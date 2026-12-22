import { listTools } from '@/server/catalog';
import { ToolCard } from '@/ui/tool-card';

export default async function ToolsPage() {
  const tools = await listTools();
  return tools.map((tool) => <ToolCard key={tool.id} tool={tool} />);
}
