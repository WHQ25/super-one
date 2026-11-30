import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * State a read reports for a session whose worktree checkout was deleted: the
 * same `_worktreeRemoved` and project-root cwd the desktop host reports. Read
 * at load time because a directory can disappear without any session event;
 * it is a filesystem fact, so it never enters the read model checkpoint.
 */
export function missingWorktreeState(
  cwd: string | null,
  projectRoot: string | null,
): { _worktreeRemoved: true; cwd: string } | null {
  if (!cwd || !projectRoot || resolve(cwd) === resolve(projectRoot) || existsSync(cwd)) return null
  return { _worktreeRemoved: true, cwd: projectRoot }
}
