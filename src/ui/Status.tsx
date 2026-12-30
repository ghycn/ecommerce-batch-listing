import { CheckCircle2, AlertCircle } from 'lucide-react';

export function Status({
  complete,
  count,
  note,
}: {
  complete: boolean;
  count?: number;
  note?: string;
}) {
  return (
    <span className={`status ${complete ? 'ready' : 'warning'}`}>
      {complete ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}{' '}
      {note || (complete ? '本机检查通过' : count ? `${count} 项待补充` : '待补充')}
    </span>
  );
}
