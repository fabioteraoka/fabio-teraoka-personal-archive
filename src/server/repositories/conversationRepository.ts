import type { Conversation, ConversationMessage } from '../../types/archive.ts';
import { query, withTransaction } from '../database/pool.ts';

export async function listConversations(): Promise<Conversation[]> {
  const res = await query<Conversation>(
    `SELECT cv.*,
            c.name AS category_name,
            p.title AS project_title,
            (SELECT COUNT(*)::int FROM messages m WHERE m.conversation_id = cv.id) AS message_count
     FROM conversations cv
     LEFT JOIN categories c ON c.id = cv.category_id
     LEFT JOIN projects p ON p.id = cv.project_id
     ORDER BY COALESCE(cv.conversation_started_at, cv.created_at) DESC`
  );
  return res.rows;
}

export async function getConversationWithMessages(id: string): Promise<Conversation | null> {
  const convRes = await query<Conversation>(
    `SELECT cv.*,
            c.name AS category_name,
            p.title AS project_title
     FROM conversations cv
     LEFT JOIN categories c ON c.id = cv.category_id
     LEFT JOIN projects p ON p.id = cv.project_id
     WHERE cv.id = $1`,
    [id]
  );

  const conv = convRes.rows[0];
  if (!conv) return null;

  const msgRes = await query<ConversationMessage>(
    `SELECT id, conversation_id, sequence_order, role, author_name, content, message_timestamp, origin_type
     FROM messages
     WHERE conversation_id = $1
     ORDER BY sequence_order ASC`,
    [id]
  );

  return {
    ...conv,
    message_count: msgRes.rows.length,
    messages: msgRes.rows,
  };
}

export async function createConversation(
  ownerUserId: string | null,
  input: {
    source_id?: string | null;
    category_id?: string | null;
    project_id?: string | null;
    category_ids?: string[];
    project_ids?: string[];
    external_conversation_id?: string | null;
    ai_provider: string;
    title: string;
    description?: string | null;
    summary?: string | null;
    origin_type: string;
    validation_status: string;
    privacy_level: string;
    conversation_started_at?: string | null;
    messages: Array<{
      sequence_order: number;
      role: 'user' | 'assistant' | 'system' | 'tool';
      author_name?: string | null;
      content: string;
      message_timestamp?: string | null;
    }>;
  }
): Promise<Conversation> {
  return withTransaction(async (client) => {
    if (input.external_conversation_id) {
      const existing = await client.query<Conversation>(
        `SELECT * FROM conversations WHERE ai_provider = $1 AND external_conversation_id = $2 LIMIT 1`,
        [input.ai_provider, input.external_conversation_id]
      );
      if (existing.rows[0]) {
        return existing.rows[0];
      }
    }

    const convRes = await client.query<Conversation>(
      `INSERT INTO conversations (
         owner_user_id, source_id, category_id, project_id, external_conversation_id,
         ai_provider, title, description, summary, origin_type, validation_status,
         privacy_level, conversation_started_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING *`,
      [
        ownerUserId,
        input.source_id ?? null,
        input.category_id ?? null,
        input.project_id ?? null,
        input.external_conversation_id ?? null,
        input.ai_provider,
        input.title,
        input.description ?? null,
        input.summary ?? null,
        input.origin_type,
        input.validation_status,
        input.privacy_level,
        input.conversation_started_at ?? null,
      ]
    );
    const conv = convRes.rows[0];

    const categoryIds = Array.from(
      new Set([...(input.category_ids ?? []), ...(input.category_id ? [input.category_id] : [])])
    );
    for (const catId of categoryIds) {
      await client.query(
        `INSERT INTO conversation_categories (conversation_id, category_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [conv.id, catId]
      );
    }

    const projectIds = Array.from(
      new Set([...(input.project_ids ?? []), ...(input.project_id ? [input.project_id] : [])])
    );
    for (const projId of projectIds) {
      await client.query(
        `INSERT INTO conversation_projects (conversation_id, project_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [conv.id, projId]
      );
    }

    const sortedMessages = [...input.messages].sort((a, b) => a.sequence_order - b.sequence_order);
    for (const msg of sortedMessages) {
      const msgOrigin = msg.role === 'assistant' ? 'ai_generated' : 'reported_in_conversation';
      await client.query(
        `INSERT INTO messages (
           conversation_id, sequence_order, role, author_name, content, message_timestamp, origin_type
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          conv.id,
          msg.sequence_order,
          msg.role,
          msg.author_name ?? null,
          msg.content,
          msg.message_timestamp ?? null,
          msgOrigin,
        ]
      );
    }

    return {
      ...conv,
      message_count: sortedMessages.length,
    };
  });
}

export async function updateConversationStatus(
  id: string,
  input: {
    validation_status: string;
    summary?: string | null;
    category_id?: string | null;
    project_id?: string | null;
  }
): Promise<Conversation | null> {
  const res = await query<Conversation>(
    `UPDATE conversations
     SET validation_status = $2,
         summary = COALESCE($3, summary),
         category_id = COALESCE($4, category_id),
         project_id = COALESCE($5, project_id),
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      id,
      input.validation_status,
      input.summary ?? null,
      input.category_id ?? null,
      input.project_id ?? null,
    ]
  );
  return res.rows[0] ?? null;
}
