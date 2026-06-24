import {
  txExplorerUrl,
  type Transaction,
} from '../api';
import { formatAmount, formatTime, shortenHash } from '../format';

interface Props {
  transactions: Transaction[];
  loading: boolean;
  error: string | null;
}

export function TransactionsTable({ transactions, loading, error }: Props) {
  // Newest first. Sort defensively on timestamp; fall back to input order.
  const rows = [...transactions].sort((a, b) => {
    const ta = new Date(a.timestamp).getTime();
    const tb = new Date(b.timestamp).getTime();
    if (Number.isNaN(ta) || Number.isNaN(tb)) return 0;
    return tb - ta;
  });

  return (
    <div className="card">
      <h3 className="card-title">Transactions</h3>

      {error && <div className="alert alert-error">{error}</div>}
      {!error && loading && transactions.length === 0 && (
        <div className="muted pad">Loading transactions…</div>
      )}
      {!error && !loading && rows.length === 0 && (
        <div className="muted pad">No transactions yet.</div>
      )}

      {rows.length > 0 && (
        <div className="table-wrap">
          <table className="tx-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Vendor</th>
                <th className="num">Amount</th>
                <th>Category</th>
                <th>Decision</th>
                <th>Reason</th>
                <th>Ledger</th>
                <th>Tx hash</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((tx) => (
                <tr key={tx.tx_id}>
                  <td className="mono nowrap">{formatTime(tx.timestamp)}</td>
                  <td>{tx.vendor}</td>
                  <td className="num mono">{formatAmount(tx.amount)}</td>
                  <td>{tx.category}</td>
                  <td>
                    <span
                      className={
                        'badge ' +
                        (tx.decision === 'approved'
                          ? 'badge-green'
                          : 'badge-red')
                      }
                    >
                      {tx.decision}
                    </span>
                    {tx.escalated && (
                      <span className="badge badge-amber ml4">esc</span>
                    )}
                  </td>
                  <td className="reason">{tx.reason ?? '—'}</td>
                  <td className="mono nowrap">{tx.ledger}</td>
                  <td className="mono">
                    {tx.tx_hash ? (
                      <a
                        className="link"
                        href={tx.explorer ?? txExplorerUrl(tx.tx_hash)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {shortenHash(tx.tx_hash)} ↗
                      </a>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
