import { useState } from 'react';
import { Icon } from '../ui/Icon';
import { Button } from '../ui/Button';

const EMOJIS = ['👍', '👏', '❤️', '😂', '🎉', '🔥'];

export function RoomControls({
  media,
  onToggleVideo,
  onToggleAudio,
  onReconnect,
  onLeave,
  leaving,
  canReconnect,
  // New props
  isSharingScreen,
  onToggleScreenShare,
  unreadChatCount = 0,
  activePanel,
  onTogglePanel,
  onSendReaction,
  isHost,
  isLocked,
  permissions,
  isFullscreen = false,
  onToggleFullscreen,
  recordingStatus = 'idle',
  recordingDuration = 0,
  onStartRecording,
  onStopRecording,
}) {
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const videoUsable = media.videoAvailable;
  const audioUsable = media.audioAvailable;
  const acquiring = media.requesting;

  const canShareScreen = isHost || (permissions?.canShareScreen ?? true);
  const canReact = isHost || (permissions?.canReact ?? true);

  const formatDuration = (sec) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  return (
    <>
      {/* DESKTOP LAYOUT (>= 640px): Standard single sleek row */}
      <div className="hidden sm:flex relative flex-wrap items-center justify-center gap-1.5 sm:gap-2 px-1" role="group" aria-label="Call controls">
        {/* Mic toggle */}
        <Button
          variant={media.audioEnabled ? 'secondary' : 'danger'}
          onClick={onToggleAudio}
          disabled={acquiring}
          aria-pressed={media.audioEnabled}
          aria-label={media.audioEnabled ? 'Mute microphone' : 'Unmute microphone'}
          title={media.audioEnabled ? 'Mute microphone' : 'Unmute microphone'}
          icon={media.audioEnabled ? 'mic' : 'micOff'}
          className="px-3"
        />

        {/* Cam toggle */}
        <Button
          variant={media.videoEnabled ? 'secondary' : 'danger'}
          onClick={onToggleVideo}
          disabled={acquiring}
          aria-pressed={media.videoEnabled}
          aria-label={media.videoEnabled ? 'Turn off camera' : 'Turn on camera'}
          title={media.videoEnabled ? 'Turn off camera' : 'Turn on camera'}
          icon={media.videoEnabled ? 'video' : 'videoOff'}
          className="px-3"
        />

        {/* Screen share toggle */}
        <Button
          variant={isSharingScreen ? 'accent' : 'secondary'}
          onClick={canShareScreen ? onToggleScreenShare : undefined}
          disabled={!canShareScreen && !isSharingScreen}
          aria-pressed={isSharingScreen}
          aria-label={!canShareScreen ? 'Screen sharing is disabled by host' : isSharingScreen ? 'Stop screen share' : 'Share screen'}
          title={!canShareScreen ? 'Screen sharing is disabled by host' : isSharingScreen ? 'Stop screen share' : 'Share screen'}
          icon="screenShare"
          className="px-3"
        />

        {/* Reactions picker */}
        {canReact && (
          <div className="relative">
            <Button
              variant={showEmojiPicker ? 'secondary' : 'ghost'}
              onClick={() => setShowEmojiPicker((v) => !v)}
              aria-label="Reactions"
              icon="smile"
              className="px-2.5 sm:px-3"
            />
            {showEmojiPicker && (
              <>
                <div
                  className="fixed inset-0 z-40 cursor-default"
                  onClick={() => setShowEmojiPicker(false)}
                  aria-hidden="true"
                />
                <div className="absolute bottom-full mb-3 left-1/2 -translate-x-1/2 flex items-center gap-1 rounded-full bg-surface-raised/95 backdrop-blur-md px-2 py-1.5 shadow-2xl border border-border-strong z-50">
                  {EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      className="grid h-8 w-8 place-items-center text-lg hover:scale-125 transition-transform select-none cursor-pointer rounded-full hover:bg-surface-overlay"
                      onClick={() => {
                        onSendReaction?.(emoji);
                        setShowEmojiPicker(false);
                      }}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {/* Chat drawer toggle */}
        <div className="relative">
          <Button
            variant={activePanel === 'chat' ? 'secondary' : 'ghost'}
            onClick={() => onTogglePanel('chat')}
            aria-label="Toggle chat"
            icon="chat"
            className="px-2.5 sm:px-3"
          />
          {unreadChatCount > 0 && activePanel !== 'chat' && (
            <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-accent text-[9px] font-bold text-canvas pointer-events-none">
              {unreadChatCount > 9 ? '9+' : unreadChatCount}
            </span>
          )}
        </div>

        {/* Participants drawer toggle */}
        <Button
          variant={activePanel === 'participants' ? 'secondary' : 'ghost'}
          onClick={() => onTogglePanel('participants')}
          aria-label="Toggle participants list"
          icon="people"
          className="px-2.5 sm:px-3"
        />

        {/* Host recording control */}
        {isHost && (
          <Button
            variant={recordingStatus === 'recording' ? 'danger' : 'ghost'}
            onClick={recordingStatus === 'recording' ? onStopRecording : onStartRecording}
            aria-label={recordingStatus === 'recording' ? 'Stop recording' : 'Record meeting'}
            title={recordingStatus === 'recording' ? `Stop recording (${formatDuration(recordingDuration)})` : 'Record meeting'}
            icon="record"
            className="px-3"
          />
        )}

        {/* Device settings */}
        <Button
          variant={activePanel === 'devices' ? 'secondary' : 'ghost'}
          onClick={() => onTogglePanel('devices')}
          aria-label="Audio & Video settings"
          icon="settings"
          className="px-2.5 sm:px-3"
        />

        {/* Meeting settings (host only) */}
        {isHost && (
          <div className="relative">
            <Button
              variant={activePanel === 'meetingSettings' ? 'secondary' : 'ghost'}
              onClick={() => onTogglePanel('meetingSettings')}
              aria-label="Meeting settings"
              icon="sliders"
              className="px-2.5 sm:px-3"
            />
            {isLocked && (
              <span className="absolute -top-1 -right-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-warning pointer-events-none" title="Room is locked">
                <svg viewBox="0 0 10 12" className="h-2 w-2 text-canvas fill-current">
                  <path d="M8 5V3.5a3 3 0 0 0-6 0V5H1v6h8V5H8zm-4 0V3.5a1 1 0 0 1 2 0V5H4z" />
                </svg>
              </span>
            )}
          </div>
        )}

        {/* Reconnect retry */}
        <Button variant="ghost" onClick={onReconnect} disabled={!canReconnect} icon="refresh" title="Reconnect call" className="px-3" />

        {/* Leave call */}
        <Button
          variant="danger"
          onClick={onLeave}
          loading={leaving}
          icon="callEnd"
          title="Leave call"
          className="ml-0 sm:ml-2 px-3 !bg-danger !text-white hover:!bg-danger/90 border-transparent shadow-sm font-semibold"
        />
      </div>

      {/* MOBILE LAYOUT (< 640px): Clean 2-Row Grid */}
      <div className="flex sm:hidden flex-col items-center justify-center gap-1.5 w-full max-w-sm px-1 select-none" role="group" aria-label="Mobile call controls">
        {/* Row 1: Primary Controls (Mic, Cam, Share, Leave) */}
        <div className="flex items-center justify-between gap-1.5 w-full">
          {/* Mic */}
          <Button
            variant={media.audioEnabled ? 'secondary' : 'danger'}
            onClick={onToggleAudio}
            disabled={acquiring}
            aria-pressed={media.audioEnabled}
            aria-label={media.audioEnabled ? 'Mute microphone' : 'Unmute microphone'}
            icon={media.audioEnabled ? 'mic' : 'micOff'}
            className="flex-1 h-10 px-2 justify-center"
          />

          {/* Cam */}
          <Button
            variant={media.videoEnabled ? 'secondary' : 'danger'}
            onClick={onToggleVideo}
            disabled={acquiring}
            aria-pressed={media.videoEnabled}
            aria-label={media.videoEnabled ? 'Turn off camera' : 'Turn on camera'}
            icon={media.videoEnabled ? 'video' : 'videoOff'}
            className="flex-1 h-10 px-2 justify-center"
          />

          {/* Screen share */}
          <Button
            variant={isSharingScreen ? 'accent' : 'secondary'}
            onClick={canShareScreen ? onToggleScreenShare : undefined}
            disabled={!canShareScreen && !isSharingScreen}
            aria-pressed={isSharingScreen}
            aria-label={isSharingScreen ? 'Stop screen share' : 'Share screen'}
            title={isSharingScreen ? 'Stop screen share' : 'Share screen'}
            icon="screenShare"
            className="flex-1 h-10 px-2 justify-center"
          />

          {/* Leave call */}
          <Button
            variant="danger"
            onClick={onLeave}
            loading={leaving}
            icon="callEnd"
            aria-label="Leave call"
            className="flex-1 h-10 px-2 justify-center !bg-danger !text-white hover:!bg-danger/90 border-transparent shadow-sm"
          />
        </div>

        {/* Row 2: Secondary Controls (Reactions, Chat, People, 3-Dots More) */}
        <div className="flex items-center justify-between gap-1.5 w-full">
          {/* Reactions */}
          {canReact && (
            <div className="relative flex-1 flex justify-center">
              <Button
                variant={showEmojiPicker ? 'secondary' : 'ghost'}
                onClick={() => {
                  setShowEmojiPicker((v) => !v);
                  setShowMoreMenu(false);
                }}
                aria-label="Reactions"
                icon="smile"
                className="w-full h-9 px-2 justify-center"
              />
              {showEmojiPicker && (
                <>
                  <div
                    className="fixed inset-0 z-40 cursor-default"
                    onClick={() => setShowEmojiPicker(false)}
                    aria-hidden="true"
                  />
                  <div className="absolute bottom-full mb-2 left-0 sm:left-1/2 sm:-translate-x-1/2 flex items-center gap-1 rounded-full bg-surface-raised/95 backdrop-blur-md px-2 py-1.5 shadow-2xl border border-border-strong z-50">
                    {EMOJIS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        className="grid h-8 w-8 place-items-center text-lg hover:scale-125 transition-transform select-none cursor-pointer rounded-full hover:bg-surface-overlay"
                        onClick={() => {
                          onSendReaction?.(emoji);
                          setShowEmojiPicker(false);
                        }}
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Chat drawer toggle */}
          <div className="relative flex-1 flex justify-center">
            <Button
              variant={activePanel === 'chat' ? 'secondary' : 'ghost'}
              onClick={() => {
                onTogglePanel('chat');
                setShowMoreMenu(false);
              }}
              aria-label="Toggle chat"
              icon="chat"
              className="w-full h-9 px-2 justify-center"
            />
            {unreadChatCount > 0 && activePanel !== 'chat' && (
              <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-accent text-[9px] font-bold text-canvas pointer-events-none">
                {unreadChatCount > 9 ? '9+' : unreadChatCount}
              </span>
            )}
          </div>

          {/* Participants drawer toggle */}
          <div className="flex-1 flex justify-center">
            <Button
              variant={activePanel === 'participants' ? 'secondary' : 'ghost'}
              onClick={() => {
                onTogglePanel('participants');
                setShowMoreMenu(false);
              }}
              aria-label="Toggle participants list"
              icon="people"
              className="w-full h-9 px-2 justify-center"
            />
          </div>

          {/* 3-Dots More Options (⋮) */}
          <div className="relative flex-1 flex justify-center">
            <Button
              variant={showMoreMenu ? 'secondary' : 'ghost'}
              onClick={() => {
                setShowMoreMenu((v) => !v);
                setShowEmojiPicker(false);
              }}
              aria-label="More options"
              icon="dotsVertical"
              className="w-full h-9 px-2 justify-center"
            />
            {isLocked && !showMoreMenu && (
              <span className="absolute -top-1 -right-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-warning pointer-events-none" title="Room is locked">
                <svg viewBox="0 0 10 12" className="h-2 w-2 text-canvas fill-current">
                  <path d="M8 5V3.5a3 3 0 0 0-6 0V5H1v6h8V5H8zm-4 0V3.5a1 1 0 0 1 2 0V5H4z" />
                </svg>
              </span>
            )}

            {/* 3-Dots Popup Menu */}
            {showMoreMenu && (
              <>
                <div
                  className="fixed inset-0 z-40 cursor-default"
                  onClick={() => setShowMoreMenu(false)}
                  aria-hidden="true"
                />
                <div className="absolute bottom-full mb-2 right-0 w-60 rounded-2xl bg-surface-raised/95 backdrop-blur-md p-1.5 shadow-2xl border border-border-strong z-50 flex flex-col gap-1 text-xs">
                  {/* Host recording control */}
                  {isHost && (
                    <button
                      type="button"
                      className={`flex items-center gap-3 px-3 py-2.5 rounded-xl transition-colors w-full text-left font-medium ${
                        recordingStatus === 'recording'
                          ? 'bg-danger/10 text-danger hover:bg-danger/20'
                          : 'hover:bg-surface-overlay text-ink'
                      }`}
                      onClick={() => {
                        setShowMoreMenu(false);
                        recordingStatus === 'recording' ? onStopRecording?.() : onStartRecording?.();
                      }}
                    >
                      <span className={recordingStatus === 'recording' ? 'text-danger animate-pulse' : 'text-ink-muted'}>
                        <Icon name="record" size={16} />
                      </span>
                      <span>
                        {recordingStatus === 'recording' ? `Stop recording (${formatDuration(recordingDuration)})` : 'Record meeting'}
                      </span>
                    </button>
                  )}

                  {/* Device settings */}
                  <button
                    type="button"
                    className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-surface-overlay text-ink transition-colors w-full text-left font-medium"
                    onClick={() => {
                      setShowMoreMenu(false);
                      onTogglePanel('devices');
                    }}
                  >
                    <span className="text-ink-muted"><Icon name="settings" size={16} /></span>
                    <span>Audio & Video settings</span>
                  </button>

                  {/* Meeting settings (host only) */}
                  {isHost && (
                    <button
                      type="button"
                      className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-surface-overlay text-ink transition-colors w-full text-left font-medium"
                      onClick={() => {
                        setShowMoreMenu(false);
                        onTogglePanel('meetingSettings');
                      }}
                    >
                      <span className="text-ink-muted"><Icon name="sliders" size={16} /></span>
                      <span className="flex-1">Meeting settings</span>
                      {isLocked && (
                        <span className="rounded bg-warning/20 text-warning text-[10px] px-1.5 py-0.5 font-bold">
                          Locked
                        </span>
                      )}
                    </button>
                  )}

                  {/* Reconnect retry */}
                  <button
                    type="button"
                    disabled={!canReconnect}
                    className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-surface-overlay text-ink disabled:opacity-40 transition-colors w-full text-left font-medium"
                    onClick={() => {
                      setShowMoreMenu(false);
                      onReconnect?.();
                    }}
                  >
                    <span className="text-ink-muted"><Icon name="refresh" size={16} /></span>
                    <span>Reconnect call</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

