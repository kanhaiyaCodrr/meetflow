import { useState } from 'react';
import { Icon } from '../ui/Icon';
import { Button } from '../ui/Button';
import { initialsFromName } from '../../utils/displayName';
import { ConnectionQualityBadge } from './ConnectionQualityBadge';

/**
 * Phase 8: Participants Panel with Host Moderation Controls
 * Shows roster, quality stats, speaking indicator rings, and lets host
 * kick/mute participants or end the meeting.
 */
export function ParticipantsPanel({
  roster = [],
  peers = [],
  self,
  hostId,
  media,
  isHost,
  localIsSpeaking = false,
  onRemoveParticipant,
  onMuteParticipant,
  onEndMeeting,
  onClose,
}) {
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [removingId, setRemovingId] = useState(null);
  const [mutingId, setMutingId] = useState(null);

  const getPeerStatus = (participant) => {
    if (participant.id === self?.id) {
      return {
        micOn: media.audioEnabled,
        camOn: media.videoEnabled,
        isSelf: true,
        quality: null,
        stats: null,
        isSpeaking: localIsSpeaking && media.audioEnabled,
      };
    }
    const peerMatch = peers.find((p) => p.id === participant.id);
    const audioLevel = peerMatch?.stats?.audioLevel ?? 0;
    return {
      micOn: peerMatch?.micOn ?? peerMatch?.hasAudio ?? true,
      camOn: peerMatch?.camOn ?? peerMatch?.hasVideo ?? true,
      isSelf: false,
      quality: peerMatch?.quality ?? 'unknown',
      stats: peerMatch?.stats ?? null,
      isSpeaking: audioLevel > 0.01 && peerMatch?.micOn !== false,
    };
  };

  const handleRemove = async (participantId) => {
    setRemovingId(participantId);
    await onRemoveParticipant?.(participantId);
    setRemovingId(null);
  };

  const handleMute = async (participantId, currentlyMuted) => {
    setMutingId(participantId);
    await onMuteParticipant?.(participantId, !currentlyMuted);
    setMutingId(null);
  };

  const handleEndMeeting = async () => {
    setConfirmEnd(false);
    await onEndMeeting?.();
  };

  return (
    <div className="flex h-full w-full flex-col bg-surface border-l border-border-subtle">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border-subtle px-3.5 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="sm:hidden -ml-1 rounded-lg p-1.5 text-ink-muted hover:bg-surface-overlay hover:text-ink active:scale-95 transition-all"
            aria-label="Back to meeting"
          >
            <Icon name="chevronLeft" size={20} />
          </button>
          <Icon name="people" size={18} className="text-accent" />
          <h2 className="text-sm font-semibold text-ink">Participants ({roster.length})</h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-ink-muted hover:bg-surface-overlay hover:text-ink active:scale-95 transition-all"
          aria-label="Close panel"
        >
          <Icon name="close" size={18} />
        </button>
      </div>

      {/* Participant list */}
      <div className="flex-1 overflow-y-auto p-3 space-y-1">
        {roster.map((member) => {
          const status = getPeerStatus(member);
          const isRosterHost = member.role === 'HOST' || (hostId && member.userId === hostId);
          const canRemove = isHost && !status.isSelf && !isRosterHost;
          const canMute = isHost && !status.isSelf && status.micOn;

          return (
            <div
              key={member.id}
              className="group flex items-center justify-between rounded-lg p-2.5 hover:bg-surface-overlay transition-colors"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {/* Avatar with speaking ring */}
                <span
                  className={`grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface-overlay text-xs font-semibold text-ink transition-all duration-150 ${
                    status.isSpeaking
                      ? 'ring-2 ring-success shadow-[0_0_0_2px_rgba(34,197,94,0.3)]'
                      : 'ring-1 ring-border-strong'
                  }`}
                  title={status.isSpeaking ? 'Speaking' : undefined}
                >
                  {initialsFromName(member.displayName)}
                </span>

                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-medium text-ink truncate">
                      {member.displayName} {status.isSelf ? '(You)' : ''}
                    </span>
                    {isRosterHost && (
                      <span className="rounded bg-accent/15 px-1.5 py-px text-[9.5px] font-semibold text-accent">
                        Host
                      </span>
                    )}
                    {/* Speaking animation bars */}
                    {status.isSpeaking && (
                      <span className="inline-flex items-end gap-0.5" aria-label="Speaking">
                        {[3, 5, 7, 5, 3].map((h, i) => (
                          <span
                            key={i}
                            className="rounded-sm bg-success animate-pulse"
                            style={{ width: '2px', height: `${h}px`, animationDelay: `${i * 60}ms` }}
                          />
                        ))}
                      </span>
                    )}
                  </div>
                  {status.quality && status.quality !== 'unknown' && (
                    <div className="flex items-center gap-1 mt-0.5">
                      <ConnectionQualityBadge quality={status.quality} stats={status.stats} size="sm" showLabel />
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {/* Mic icon — green when speaking */}
                {status.micOn ? (
                  <Icon name="mic" size={13} className={status.isSpeaking ? 'text-success' : 'text-ink-muted'} />
                ) : (
                  <Icon name="micOff" size={13} className="text-warning" />
                )}
                {/* Cam icon */}
                {status.camOn ? (
                  <Icon name="video" size={13} className="text-ink-muted" />
                ) : (
                  <Icon name="videoOff" size={13} className="text-warning" />
                )}

                {/* Host: mute button */}
                {canMute && (
                  <button
                    type="button"
                    onClick={() => handleMute(member.id, !status.micOn)}
                    disabled={mutingId === member.id}
                    className="ml-0.5 rounded p-1 text-ink-muted opacity-0 group-hover:opacity-100 hover:bg-warning/15 hover:text-warning transition-all"
                    title="Mute participant"
                    aria-label={`Mute ${member.displayName}`}
                  >
                    {mutingId === member.id
                      ? <span className="block h-3 w-3 rounded-full border-2 border-current border-t-transparent animate-spin" />
                      : <Icon name="micOff" size={13} />
                    }
                  </button>
                )}

                {/* Host: remove button */}
                {canRemove && (
                  <button
                    type="button"
                    onClick={() => handleRemove(member.id)}
                    disabled={removingId === member.id}
                    className="rounded p-1 text-ink-muted opacity-0 group-hover:opacity-100 hover:bg-danger/15 hover:text-danger transition-all"
                    title="Remove participant"
                    aria-label={`Remove ${member.displayName}`}
                  >
                    {removingId === member.id
                      ? <span className="block h-3 w-3 rounded-full border-2 border-current border-t-transparent animate-spin" />
                      : <Icon name="close" size={13} />
                    }
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Host: End Meeting */}
      {isHost && (
        <div className="border-t border-border-subtle p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {confirmEnd ? (
            <div className="rounded-lg bg-danger/10 border border-danger/30 p-3 space-y-2">
              <p className="text-xs font-medium text-danger">End meeting for everyone?</p>
              <div className="flex gap-2">
                <Button variant="danger" onClick={handleEndMeeting} className="flex-1 text-xs py-1.5">
                  Yes, End
                </Button>
                <Button variant="ghost" onClick={() => setConfirmEnd(false)} className="flex-1 text-xs py-1.5">
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="danger"
              onClick={() => setConfirmEnd(true)}
              icon="callEnd"
              className="w-full"
            >
              End Meeting for All
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
