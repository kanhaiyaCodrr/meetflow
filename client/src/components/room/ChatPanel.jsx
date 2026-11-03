import { useEffect, useRef, useState } from 'react';
import { Icon } from '../ui/Icon';
import { Button } from '../ui/Button';

export function ChatPanel({
  messages = [],
  onSendMessage,
  onClose,
  selfName,
  chatLoading = false,
  chatError = null,
  canChat = true,
  isHost = false,
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const messagesEndRef = useRef(null);

  const isChatAllowed = canChat || isHost;

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!isChatAllowed) return;
    const trimmed = text.trim();
    if (!trimmed || sending) return;

    setSending(true);
    try {
      await onSendMessage(trimmed);
      setText('');
    } catch {
      // Error handled by hook note
    } finally {
      setSending(false);
    }
  };

  const formatTime = (isoString) => {
    try {
      return new Date(isoString).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  };

  return (
    <div className="flex h-full w-full flex-col bg-surface border-l border-border-subtle">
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
          <Icon name="chat" size={18} className="text-accent" />
          <h2 className="text-sm font-semibold text-ink">In-call messages</h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-ink-muted hover:bg-surface-overlay hover:text-ink active:scale-95 transition-all"
          aria-label="Close chat"
        >
          <Icon name="close" size={18} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
        {chatLoading ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-ink-muted px-4">
            <Icon name="loader" size={24} className="mb-2 opacity-40 animate-spin" />
            <p className="text-xs font-medium">Loading messages...</p>
          </div>
        ) : chatError ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-danger px-4">
            <Icon name="alert" size={24} className="mb-2 opacity-40" />
            <p className="text-xs font-medium">{chatError}</p>
            <button onClick={() => window.location.reload()} className="mt-2 text-[11px] underline text-ink-muted hover:text-ink">
              Reload to retry
            </button>
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-ink-muted px-4">
            <Icon name="chat" size={32} className="mb-2 opacity-40" />
            <p className="text-xs font-medium">No messages yet</p>
            <p className="text-[11px] text-ink-muted mt-1">Messages sent during the call are visible to everyone.</p>
          </div>
        ) : (
          messages.map((msg, idx) => {
            const isSelf = msg.senderName === selfName;
            return (
              <div key={msg.id || idx} className={`flex flex-col ${isSelf ? 'items-end' : 'items-start'}`}>
                <div className="flex items-baseline gap-2 mb-0.5">
                  <span className="text-[11px] font-semibold text-ink-muted">{isSelf ? 'You' : msg.senderName}</span>
                  <span className="text-[10px] text-ink-faint">{formatTime(msg.createdAt)}</span>
                </div>
                <div
                  className={`max-w-[85%] rounded-lg px-3 py-2 text-xs break-words ${
                    isSelf ? 'bg-accent text-canvas rounded-br-none' : 'bg-surface-overlay text-ink rounded-bl-none border border-border-subtle'
                  }`}
                >
                  {msg.message}
                </div>
              </div>
            );
          })
        )}
        <div ref={messagesEndRef} />
      </div>

      {!isChatAllowed ? (
        <div className="border-t border-border-subtle bg-surface-raised/60 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-center">
          <p className="text-xs text-ink-muted">The host has disabled in-call chat.</p>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="shrink-0 border-t border-border-subtle p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-surface flex items-center gap-2">
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Send a message…"
            maxLength={500}
            className="flex-1 h-10 rounded-full border border-border-strong bg-canvas px-4 py-2 text-sm text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none transition-colors shadow-inner"
          />
          <Button size="sm" variant="primary" type="submit" disabled={!text.trim() || sending} className="h-10 rounded-full px-5 font-semibold shrink-0">
            Send
          </Button>
        </form>
      )}
    </div>
  );
}
