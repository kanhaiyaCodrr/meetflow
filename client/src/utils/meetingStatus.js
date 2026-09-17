/**
 * How each meeting status is described to a person, shared by the lobby and the
 * room hand-off so the two screens cannot disagree about the same meeting.
 *
 * The copy is deliberately factual: the API's `status` is the only source. A
 * SCHEDULED meeting is described as not started rather than as unavailable, because
 * starting it is exactly what the first participant joining does; and ACTIVE means
 * somebody is in the room right now, which is why the room and the lobby share this
 * one table instead of each inventing a sentence for the same fact.
 */
export const MEETING_STATUS = Object.freeze({
  SCHEDULED: {
    tone: 'neutral',
    alert: 'info',
    label: 'Scheduled',
    message: "This meeting hasn't started yet. Joining it is what starts it.",
  },
  ACTIVE: { tone: 'ok', alert: 'success', label: 'In progress', message: 'Someone is already in this meeting.' },
  ENDED: { tone: 'warn', alert: 'warning', label: 'Ended', message: 'This meeting has ended. Start a new one from your dashboard.' },
  CANCELLED: { tone: 'error', alert: 'error', label: 'Cancelled', message: 'This meeting was cancelled.' },
});

/** Statuses the lobby must not offer to walk through a door with. */
export const CLOSED_STATUSES = Object.freeze(['ENDED', 'CANCELLED']);

export function statusView(status) {
  return MEETING_STATUS[status] ?? { tone: 'neutral', alert: 'info', label: status ?? 'Unknown', message: null };
}
