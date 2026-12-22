import { sql } from 'drizzle-orm';
import { integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

export const members = pgTable('members', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  role: text('role').$type<'member' | 'admin'>().notNull().default('member'),
});

export const sessions = pgTable('sessions', {
  id: text('id').primaryKey(),
  memberId: uuid('member_id').notNull().references(() => members.id),
});

export const tools = pgTable('tools', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  status: text('status').$type<'available' | 'on_loan' | 'retired'>().notNull().default('available'),
});

export const loans = pgTable(
  'loans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    toolId: uuid('tool_id')
      .notNull()
      .references(() => tools.id),
    memberId: uuid('member_id').notNull().references(() => members.id),
    dueAt: timestamp('due_at').notNull(),
    returnedAt: timestamp('returned_at'),
  },
  (t) => [uniqueIndex('one_open_loan_per_tool').on(t.toolId).where(sql`returned_at is null`)],
);

export const fees = pgTable('fees', {
  id: uuid('id').primaryKey().defaultRandom(),
  loanId: uuid('loan_id').notNull().references(() => loans.id),
  cents: integer('cents').notNull(),
});

export const auditLog = pgTable('audit_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  action: text('action').notNull(),
  subjectId: text('subject_id').notNull(),
  actorId: uuid('actor_id').notNull().references(() => members.id),
});
