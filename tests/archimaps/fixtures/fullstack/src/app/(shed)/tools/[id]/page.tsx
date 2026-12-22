import { getTool } from '@/server/catalog';
import { Button } from '@/ui/button';
import { borrowTool } from './actions';

export default async function ToolPage({ params }: { params: Promise<{ id: string }> }) {
  const tool = await getTool((await params).id);
  return (
    <form action={borrowTool}>
      <input type="hidden" name="toolId" value={tool.id} />
      <Button>Borrow {tool.name}</Button>
    </form>
  );
}
