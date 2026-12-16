import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

type Props = {
  label: string;
  className: string;
  onExit: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDialogElement>) => void;
  children: ReactNode;
};

export default function StudyDialog({ label, className, onExit, onKeyDown, children }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // Close while the trigger is still mounted so the browser can restore focus.
    return () => element.close();
  }, []);

  return createPortal(<dialog ref={dialog} className={`study-dialog ${className}`} aria-label={label}
    onCancel={event => { event.preventDefault(); onExit(); }}
    onKeyDown={event => {
      // Space, arrows and number keys belong to the open dialog, never to the card behind it.
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); onExit(); return; }
      onKeyDown?.(event);
    }}>
    {children}
  </dialog>, document.body);
}
