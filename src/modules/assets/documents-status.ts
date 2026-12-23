export const documentFields = [
  ['Insurance', 'InsuredUpto'], ['Permit', 'PermitUpto'],
  ['Fitness Certificate', 'FitnessUpto'], ['PUC Certificate', 'PolutionUpto'], ['Road Tax', 'TaxUpto'],
] as const;

// ERP uses 1900-01-01 as an unset date. Compare calendar days in UTC.
export function documentStatus(value: unknown, asOf: string) {
  const raw = value instanceof Date ? value.toISOString().slice(0, 10) : typeof value === 'string' ? value.slice(0, 10) : '';
  const time = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? Date.parse(raw + 'T00:00:00Z') : NaN;
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== raw || raw <= '1900-01-01') {
    return { expiryDate: null, daysRemaining: null, status: 'Not recorded' };
  }
  const daysRemaining = Math.round((time - Date.parse(asOf + 'T00:00:00Z')) / 86400000);
  return { expiryDate: raw, daysRemaining, status: daysRemaining < 0 ? 'Expired' : daysRemaining <= 30 ? 'Expiring Soon' : 'Valid' };
}

export function assetDocumentStatus(row: Record<string, unknown>, asOf: string) {
  const assetId = String(row.assetId).trim();
  const category = String(row.category).trim();
  return {
    assetKey: JSON.stringify([category, assetId]), assetId, category, mjCode: typeof row.mjCode === 'number' ? row.mjCode : null,
    registration: typeof row.registration === 'string' ? row.registration.trim() || assetId : assetId,
    vehicleName: typeof row.vehicleName === 'string' ? row.vehicleName.trim() : '',
    project: typeof row.project === 'string' && row.project.trim() ? row.project.trim() : 'Unassigned',
    documents: documentFields.map(([type, field]) => ({ type, ...documentStatus(row[field], asOf) })),
  };
}
