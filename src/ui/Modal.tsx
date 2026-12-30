import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export function Modal({
  title,
  subtitle,
  children,
  footer,
  onClose,
  wide = false,
  busy = false,
  role = 'dialog',
  className = '',
  open = true,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  wide?: boolean;
  busy?: boolean;
  role?: 'dialog' | 'alertdialog';
  className?: string;
  /**
   * 是否让这个 dialog 处于打开状态。
   * 同一屏同时 showModal() 两个 dialog 时，后开的那个会独占输入焦点，
   * 底下那个看起来还在，但里面所有输入框都点不进去 —— 这里统一用 open 控制。
   */
  open?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const subtitleId = useId();
  useEffect(() => {
    const d = ref.current!;
    if (!open) {
      if (d.open) d.close();
      return;
    }
    if (!d.open) d.showModal();
    d.querySelector<HTMLElement>('[data-autofocus]')?.focus();
  }, [open]);
  // 卸载时兜底关掉，避免 body 的 scroll lock 和 inert 状态残留。
  useEffect(
    () => () => {
      const d = ref.current;
      if (d?.open) d.close();
    },
    [],
  );
  return (
    <dialog
      ref={ref}
      role={role}
      className={`${wide ? 'modal wide' : 'modal'} ${className}`.trim()}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      aria-labelledby={titleId}
      aria-describedby={subtitle ? subtitleId : undefined}
    >
      <header className="modal-head">
        <div>
          <h2 id={titleId}>{title}</h2>
          {subtitle ? <p id={subtitleId}>{subtitle}</p> : null}
        </div>
        <button
          className="icon-button"
          aria-label={`关闭${title}`}
          onClick={onClose}
          disabled={busy}
        >
          <X size={20} />
        </button>
      </header>
      {children}
      {footer ? <footer className="modal-foot">{footer}</footer> : null}
    </dialog>
  );
}
