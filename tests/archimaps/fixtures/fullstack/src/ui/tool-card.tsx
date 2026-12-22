import { Button } from './button';

export const ToolCard = ({ tool }: { tool: { id: string; name: string } }) => (
  <a href={`/tools/${tool.id}`}>
    {tool.name} <Button>See</Button>
  </a>
);
