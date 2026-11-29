import { isTodoFinished } from '@superone/chat-core'
import type { TodoListPanelItem } from './TodoListPanel'

export interface SessionTodoLike {
  id: string
  subject: string
  activeForm?: string
  status: 'pending' | 'in_progress' | 'completed' | 'skipped' | 'failed'
  description?: string
  owner?: string
  blocks?: string[]
  blockedBy?: string[]
}

export function toTodoListPanelItems(todos: Record<string, SessionTodoLike>): TodoListPanelItem[] {
  const list = Object.values(todos)
  if (list.length === 0) return []
  const inverseBlockers: Record<string, string[]> = {}
  for (const item of list) {
    for (const blockedId of item.blocks ?? []) {
      if (!inverseBlockers[blockedId]) inverseBlockers[blockedId] = []
      inverseBlockers[blockedId].push(item.id)
    }
  }
  return list.map((todo) => ({
    id: todo.id,
    text: todo.status === 'in_progress' && todo.activeForm ? todo.activeForm : todo.subject,
    status: todo.status,
    description: todo.description || undefined,
    owner: todo.owner,
    blockedBy: Array.from(new Set([...(todo.blockedBy ?? []), ...(inverseBlockers[todo.id] ?? [])]))
      .filter((blockerId) => todos[blockerId] && !isTodoFinished(todos[blockerId].status))
      .map((blockerId) => todos[blockerId].id),
  }))
}
