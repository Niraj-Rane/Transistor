'use client'

/**
 * copilotConversationsApi — client for the Copilot conversation-history endpoints
 * (Supabase-backed, /approval/copilot/conversations/*).
 *
 * Conversations are NOT per-phone — a chat can span any pages. Each has an
 * auto-generated summary title. Messages persist so a chat can be resumed.
 */

import { adminApi } from '@/lib/adminApi'

export interface ConversationSummary {
  conversation_id: number
  title:           string
  message_count:   number
  created_at:      string
  updated_at:      string
}

export interface StoredMessage {
  message_id: number
  role:       'user' | 'assistant' | 'system'
  content:    string
  proposal:   unknown | null
  created_at: string
}

export async function createConversation(title = 'New conversation'): Promise<ConversationSummary> {
  return adminApi<ConversationSummary>('/approval/copilot/conversations', {
    method: 'POST',
    body:   { title },
  })
}

export async function listConversations(): Promise<ConversationSummary[]> {
  const res = await adminApi<{ conversations: ConversationSummary[] }>(
    '/approval/copilot/conversations',
    { query: { limit: 50 } },
  )
  return res.conversations
}

export async function getConversation(
  id: number,
): Promise<{ conversation: ConversationSummary; messages: StoredMessage[] }> {
  return adminApi(`/approval/copilot/conversations/${id}`)
}

export async function addMessage(
  conversationId: number,
  role: 'user' | 'assistant' | 'system',
  content: string,
  proposal?: unknown | null,
): Promise<StoredMessage> {
  return adminApi<StoredMessage>(`/approval/copilot/conversations/${conversationId}/messages`, {
    method: 'POST',
    body:   { role, content, proposal: proposal ?? null },
  })
}

export async function autoTitle(
  conversationId: number,
  firstUserMessage: string,
  firstAssistantReply: string,
): Promise<{ title: string }> {
  return adminApi<{ conversation_id: number; title: string }>(
    `/approval/copilot/conversations/${conversationId}/auto-title`,
    { method: 'POST', body: { first_user_message: firstUserMessage, first_assistant_reply: firstAssistantReply } },
  )
}

export async function renameConversation(conversationId: number, title: string): Promise<void> {
  await adminApi(`/approval/copilot/conversations/${conversationId}`, {
    method: 'PATCH',
    body:   { title },
  })
}

export async function deleteConversation(conversationId: number): Promise<void> {
  await adminApi(`/approval/copilot/conversations/${conversationId}`, { method: 'DELETE' })
}
