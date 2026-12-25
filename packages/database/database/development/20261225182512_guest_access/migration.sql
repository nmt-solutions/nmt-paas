-- Preserve the diagnostic allowlist while identifying execution reads.
ALTER TABLE "SecurityAudit"
  DROP CONSTRAINT audit_action,
  ADD CONSTRAINT audit_action CHECK (
    (category='identity' AND action IN (
      'Signed in','Administrator verified','Session revoked','Revocation unconfirmed',
      'Node enrolled','Node identity revoked',
      'Client credential issued','Client credential rotated','Client credential revoked','Deployment status read'
    )) OR
    (category='secret' AND action IN (
      'Secrets listed','Secret created','Secret updated','Secret checked','Build secret accessed',
      'Runtime secret accessed','Job secret accessed',
      'Secret access changed','Secret key rotated','Secret revoked','Secret recovered'
    )) OR
    (category='policy' AND action IN (
      'Provisioning enabled','Provisioning disabled','Provisioning policy updated','Recovery window updated',
      'Node drain requested','Node resumed'
    )) OR
    (category='release' AND action IN (
      'Automatic release requested','Force apply requested','Reviewed release requested','Release requested',
      'Image published','Publication unconfirmed','Publication failed','Release rejected','Release expired',
      'Build ended','Production switched','Production rolled back','Production switch failed','Readiness timed out'
    )) OR
    (category='command' AND action IN (
      'Runtime inspection requested','Runtime start requested','Runtime stop requested',
      'Runtime result unconfirmed','Runtime command denied','Runtime running','Runtime stopped',
      'Service start requested','Service stop requested','Service restart requested','Service resize requested',
      'Recovery stop requested','Recovery stop confirmed'
    )) OR
    (category='backup' AND action IN (
      'Snapshot requested','Backup started','Backup verified','Backup unavailable','Backup failed',
      'Backup removal started','Backup expired','Backup check requested'
    )) OR
    (category='billing' AND action IN (
      'Checkout requested','Payment pending','Payment failed','Payment authorized','Payment expired',
      'Payment needs review','Payment granted','Payment refunded','Payment disputed','Payment unconfirmed',
      'Cancellation scheduled','Downgrade scheduled','Renewal requested','Renewal replacement pending',
      'Renewal ready','Renewal pending','Renewal authorized','Renewal cancelled','Renewal needs review',
      'Renewal unconfirmed','Renewal charge checking','Renewal charge waiting','Renewal charge captured',
      'Renewal refund pending','Renewal refunded','Renewal charge needs review'
    ))
  );
