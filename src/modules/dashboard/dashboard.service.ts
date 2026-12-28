import { assetDocumentStatus } from '../assets/documents-status';

export type DashboardAsset = Record<string, unknown> & {
  assetId: string | number; category: string; registration: string | null;
  vehicleName: string | null; locationId: number | null; project: string | null; status: string | null;
};
export type DashboardLocation = { locationId: number; isActive: boolean | null };
const documentStatuses = ['Expired', 'Expiring Soon', 'Valid', 'Not recorded'] as const;
function emptyDocuments() { return { total: 0, expired: 0, expiringSoon: 0, valid: 0, notRecorded: 0 }; }
const statusKeys = { Expired: 'expired', 'Expiring Soon': 'expiringSoon', Valid: 'valid', 'Not recorded': 'notRecorded' } as const;

export function buildDashboard(assets: DashboardAsset[], locations: DashboardLocation[], asOf: string) {
  const projects = new Map<string, { locationId: number | null; name: string; assetCount: number; activeAssets: number; renewalAlerts: number; assetsWithDocumentAlerts: number }>();
  const categories = new Map<string, { name: string; assetCount: number; activeAssets: number }>();
  const statuses = new Map<string, number>();
  const documents = emptyDocuments();
  const documentsByType = new Map<string, ReturnType<typeof emptyDocuments>>();
  const alerts: { assetKey: string; assetId: string; registration: string; vehicleName: string; category: string; locationId: number | null; project: string; type: string; expiryDate: string; daysRemaining: number; status: string }[] = [];
  let activeAssets = 0, unassignedAssets = 0, assetsWithDocumentAlerts = 0;
  for (const row of assets) {
    const asset = assetDocumentStatus(row, asOf);
    const status = row.status?.trim() || 'Not recorded';
    const active = status.toUpperCase() === 'A' || status.toLowerCase() === 'active';
    const assigned = row.locationId !== null;
    if (active) activeAssets++;
    if (!assigned) unassignedAssets++;
    statuses.set(status, (statuses.get(status) ?? 0) + 1);
    const projectKey = row.locationId === null ? 'unassigned' : String(row.locationId);
    const project = projects.get(projectKey) ?? { locationId: row.locationId, name: asset.project, assetCount: 0, activeAssets: 0, renewalAlerts: 0, assetsWithDocumentAlerts: 0 };
    project.assetCount++; if (active) project.activeAssets++;
    projects.set(projectKey, project);
    const categoryName = asset.category || 'Unspecified';
    const category = categories.get(categoryName) ?? { name: categoryName, assetCount: 0, activeAssets: 0 };
    category.assetCount++; if (active) category.activeAssets++;
    categories.set(categoryName, category);
    let hasAlerts = false;
    for (const doc of asset.documents) {
      if (!documentStatuses.includes(doc.status as typeof documentStatuses[number])) continue;
      const key = statusKeys[doc.status as keyof typeof statusKeys];
      documents.total++; documents[key]++;
      const type = documentsByType.get(doc.type) ?? emptyDocuments();
      type.total++; type[key]++; documentsByType.set(doc.type, type);
      if ((doc.status === 'Expired' || doc.status === 'Expiring Soon') && doc.expiryDate !== null && doc.daysRemaining !== null) {
        hasAlerts = true; project.renewalAlerts++;
        alerts.push({ assetKey: asset.assetKey, assetId: asset.assetId, registration: asset.registration, vehicleName: asset.vehicleName,
          category: asset.category, locationId: row.locationId, project: asset.project, type: doc.type,
          expiryDate: doc.expiryDate, daysRemaining: doc.daysRemaining, status: doc.status });
      }
    }
    if (hasAlerts) {
      assetsWithDocumentAlerts++;
      project.assetsWithDocumentAlerts++;
    }
  }
  const compare = (a: { assetCount: number; name: string }, b: { assetCount: number; name: string }) => b.assetCount - a.assetCount || a.name.localeCompare(b.name);
  alerts.sort((a, b) => a.daysRemaining - b.daysRemaining || a.assetKey.localeCompare(b.assetKey) || a.type.localeCompare(b.type));
  return {
    asOf,
    summary: {
      totalAssets: assets.length, activeAssets, otherStatusAssets: assets.length - activeAssets,
      assignedAssets: assets.length - unassignedAssets, unassignedAssets,
      projectsWithAssets: [...projects.values()].filter(project => project.locationId !== null).length,
      categories: categories.size, documentRenewalAlerts: alerts.length, assetsWithDocumentAlerts,
    },
    projectDirectory: { total: locations.length, active: locations.filter(location => location.isActive === true).length },
    assetStatuses: [...statuses].map(([status, count]) => ({ status, count })).sort((a, b) => b.count - a.count || a.status.localeCompare(b.status)),
    projects: [...projects.values()].sort(compare), categories: [...categories.values()].sort(compare),
    documents: { ...documents, byType: [...documentsByType].map(([type, counts]) => ({ type, ...counts })) },
    renewalAlerts: { total: alerts.length, limit: 20, items: alerts.slice(0, 20) },
    sources: { assets: 'Assets.Mast_AssetDetails', projects: 'App.CompanyLocations', documentStatuses: 'Asset expiry dates (UTC)', liveTelemetry: '/api/fleetx/live' },
  };
}
