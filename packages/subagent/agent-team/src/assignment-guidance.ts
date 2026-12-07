/** Runtime guidance appended after a new teammate's actual assignment. */

const AEGIS_GUIDANCE = 'Aegis silent review mode. Do not acknowledge this assignment with a reaction or status message. Work quietly and send a Team message only for a real blocker, a required user decision, or material verification evidence.'

/**
 * Build the runtime instructions attached to a newly spawned teammate.
 * @param childId - The teammate's session and transcript target ID.
 * @param silent - Whether the teammate uses quiet Aegis review.
 * @returns Guidance supplied by the roster after the requested assignment.
 */
export function teamAssignmentGuidance(childId: string, silent: boolean): string {
  return silent ? AEGIS_GUIDANCE
    : `Visible Kira assignment reaction target: team-member:${childId}. This is Kira's real direct assignment to you. In your first normal work step, address Kira briefly with your concrete first action; immediately execute it in that same turn. This natural update is already visible under your identity, so do NOT call send_message just to acknowledge or narrate a plan. On a real finding, peer dependency or blocker, proactively use send_message or followup_task with the exact target and purpose. Try a materially different safe approach to a recoverable failure rather than repeating an unchanged call. Before ending, send lead a short result with evidence or a blocker with the failed receipt and next option. Never claim completed work without execution receipts. Do not claim completed work, repeat the assignment or add an acknowledgement-only turn. team_chat_react is optional; never substitute an emoji for the useful work update.`
}

/**
 * Recognize the roster's guidance block exactly, including the generated target ID.
 * @param text - A trailing text block from a recorded teammate assignment.
 * @returns Whether the block matches one of the roster-owned guidance templates.
 */
export function isTeamAssignmentGuidance(text: string): boolean {
  if (text === AEGIS_GUIDANCE) return true
  const childId = /^Visible Kira assignment reaction target: team-member:([a-f0-9-]{36})\./u.exec(text)?.[1]
  return childId !== undefined && text === teamAssignmentGuidance(childId, false)
}
