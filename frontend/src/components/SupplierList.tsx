import { SupplierSummary } from '../types';

const LABEL: Record<SupplierSummary['status'], string> = {
  ok: 'responded',
  empty: 'no hotels',
  error: 'failed',
  timeout: 'timed out',
};

export function SupplierList({ suppliers }: { suppliers: SupplierSummary[] }) {
  return (
    <ul className="suppliers" aria-label="Supplier status">
      {suppliers.map((s) => (
        <li key={s.supplier} className={`status-${s.status}`}>
          <strong>Supplier {s.supplier}</strong>: {LABEL[s.status]}
          {s.status === 'ok' && ` (${s.hotelCount} hotel${s.hotelCount === 1 ? '' : 's'})`}
          {s.error && <span className="muted">: {s.error}</span>}
        </li>
      ))}
    </ul>
  );
}
