// Neon leaves cluster_name empty. Read both IDs from server-start settings
// so a session option or a copy of the application tables cannot set them.
// A partial or unrecognised Neon identity must fail the comparison.
export const clusterIdentitySql = `(
  SELECT CASE
    WHEN count(*) = 0 THEN pg_catalog.current_setting('cluster_name')
    WHEN count(*) = 2 AND bool_and(context = 'postmaster'
      AND setting IS NOT NULL AND setting ~ '^[0-9a-f]{32}$')
    THEN 'neon-' || max(setting) FILTER (WHERE name = 'neon.tenant_id')
      || '-' || max(setting) FILTER (WHERE name = 'neon.timeline_id')
  END
  FROM pg_catalog.pg_settings
  WHERE name IN ('neon.tenant_id', 'neon.timeline_id')
)`;

// A second branch of the same Neon project is not independent custody.
export function storageIdentity(cluster: string) {
  const match = /^neon-([a-f0-9]{32})-[a-f0-9]{32}$/.exec(cluster);
  return match ? "neon-" + match[1] : cluster;
}
