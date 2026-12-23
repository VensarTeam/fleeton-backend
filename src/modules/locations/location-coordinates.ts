export type LocationGeoTag = {
  geoId: number; locationId: number; name: string | null;
  latitude: number | null; longitude: number | null; isActive: number | boolean | null;
};

export function withLocationCoordinates(locations: Record<string, unknown>[], geoTags: LocationGeoTag[]) {
  const byLocation = new Map<number, { geoId: number; name: string | null; latitude: number; longitude: number }[]>();
  for (const tag of geoTags) {
    if (tag.isActive !== 1 && tag.isActive !== true) continue;
    if (typeof tag.latitude !== 'number' || !Number.isFinite(tag.latitude) || Math.abs(tag.latitude) > 90 ||
        typeof tag.longitude !== 'number' || !Number.isFinite(tag.longitude) || Math.abs(tag.longitude) > 180) continue;
    const points = byLocation.get(tag.locationId) ?? [];
    points.push({ geoId: tag.geoId, name: tag.name?.trim() || null, latitude: tag.latitude, longitude: tag.longitude });
    byLocation.set(tag.locationId, points);
  }
  for (const points of byLocation.values()) points.sort((a, b) => b.geoId - a.geoId);
  return locations.map(location => {
    const coordinates = byLocation.get(location.locationId as number) ?? [];
    const primary = coordinates[0];
    return { ...location, latitude: primary?.latitude ?? null, longitude: primary?.longitude ?? null, coordinates };
  });
}
