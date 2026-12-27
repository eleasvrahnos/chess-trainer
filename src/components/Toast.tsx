import { useEffect, useEffectEvent } from 'react';
import Icon from './Icon';

export interface ToastMessage {
  /** Changes for every new message, so the same text shown twice restarts the timer. */
  id: number;
  text: string;
  href?: string;
  linkText?: string;
}

/** A short confirmation at the bottom of the screen that hides itself after a few seconds. */
export default function Toast({ toast, onClose }: { toast: ToastMessage | null; onClose: () => void }) {
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => close(), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  if (!toast) return null;
  return (
    <div key={toast.id} className="toast" role="status">
      <span className="toast-icon" aria-hidden="true">
        <Icon name="check" size={16} />
      </span>
      <span className="toast-text">{toast.text}</span>
      {toast.href && (
        <a href={toast.href} target="_blank" rel="noreferrer">
          {toast.linkText ?? 'Open on Lichess'}
        </a>
      )}
      <button className="icon-btn" aria-label="Dismiss" onClick={onClose}>
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
