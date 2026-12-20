// The lines of a team start's summary that point the starting session at how requests and closes work (C132).
// Pure: the caller decides whether a reviewer is connected; this only builds the lines.
import { join } from 'node:path'
import { normalizeProjectPath } from '../shared/types.js'
import { ROOT } from './env.js'

// The absolute path to docs/usage.md in this repository, so it opens from any project the team is started in
export function usageDocPath(): string {
  return join(ROOT, 'docs', 'usage.md')
}

export interface ReviewerCandidate { role?: string | null; project?: string | null; attachment?: object | null }

// Whether a reviewer of this project is connected: by the Mailbox's role and project, whatever its name, so another project's
// reviewer in a folder of the same name does not count and one under another name (C103, --mailbox) does
export function projectReviewerConnected(mailboxes: readonly ReviewerCandidate[], projectDir: string): boolean {
  const me = normalizeProjectPath(projectDir)
  return mailboxes.some((m) => m.role === 'reviewer' && Boolean(m.attachment) && Boolean(m.project) && normalizeProjectPath(m.project!) === me)
}

export function startSummaryLines(usageDoc: string, reviewerConnected: boolean): string[] {
  const lines = [
    `planning session: requests are drafted from the item card (Draft request in the UI); review and close order: ${usageDoc} ("Try a round trip between roles")`,
  ]
  // With no reviewer the leader stops before the close and waits for the user's word (C133)
  if (!reviewerConnected) lines.push('no reviewer: the leader reports and waits for the user\'s "close C<n>" before the close (C133)')
  return lines
}
