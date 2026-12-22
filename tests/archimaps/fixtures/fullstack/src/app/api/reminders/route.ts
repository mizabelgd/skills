import { remindLateMembers } from '@/server/reminders';

export async function POST(request: Request) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.REMINDERS_TOKEN}`) {
    return new Response(null, { status: 401 });
  }
  return Response.json({ reminded: await remindLateMembers() });
}
