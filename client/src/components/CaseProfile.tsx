import type { OnboardingCase } from '@app/shared';
import { formatMoney, humanize } from '../lib/format';

export function CaseProfile({ c }: { c: OnboardingCase }) {
  return (
    <section className="card">
      <h2>Applicant</h2>
      <dl className="facts">
        <dt>Registration no.</dt>
        <dd>{c.registrationNumber}</dd>
        <dt>Country</dt>
        <dd>{c.country}</dd>
        <dt>Industry</dt>
        <dd>{humanize(c.industry)}</dd>
        <dt>Incorporated</dt>
        <dd>{c.incorporationDate}</dd>
        <dt>Address</dt>
        <dd>
          {c.address.line1}, {c.address.city} {c.address.postalCode}, {c.address.country}
        </dd>
        <dt>Expected volume</dt>
        <dd>{formatMoney(c.expectedMonthlyVolume)} / month</dd>
      </dl>

      <h3>Beneficial owners</h3>
      {c.beneficialOwners.length === 0 ? (
        <p className="muted">None declared.</p>
      ) : (
        <table className="table compact">
          <thead>
            <tr>
              <th>Name</th>
              <th>Born</th>
              <th>Nationality</th>
              <th className="num">Ownership</th>
            </tr>
          </thead>
          <tbody>
            {c.beneficialOwners.map((o) => (
              <tr key={o.id}>
                <td>{o.name}</td>
                <td>{o.dob}</td>
                <td>{o.nationality}</td>
                <td className="num">{o.ownershipPct}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>Documents</h3>
      {c.documents.length === 0 ? (
        <p className="muted">No documents.</p>
      ) : (
        <table className="table compact">
          <thead>
            <tr>
              <th>Type</th>
              <th>Issued</th>
              <th>Expires</th>
              <th>Extracted fields</th>
            </tr>
          </thead>
          <tbody>
            {c.documents.map((d) => (
              <tr key={d.id}>
                <td>{humanize(d.type)}</td>
                <td>{d.issueDate}</td>
                <td>{d.expiryDate ?? '—'}</td>
                <td className="fields">
                  {Object.entries(d.extractedFields).map(([k, v]) => (
                    <span key={k}>
                      {k}: <strong>{String(v) || '(blank)'}</strong>
                    </span>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
