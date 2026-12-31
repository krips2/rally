-- Rally encrypted sync, migration 001. No destructive schema operations.
-- The operator pre-approves the group and owner ID. No application route writes here.
CREATE TABLE IF NOT EXISTS sync_enrollments (
  group_id TEXT PRIMARY KEY CHECK(length(group_id)=64),
  owner_id TEXT NOT NULL CHECK(length(owner_id)=64),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS sync_groups (
  group_id TEXT PRIMARY KEY REFERENCES sync_enrollments(group_id),
  owner_id TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 1 CHECK(epoch>0),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS sync_devices (
  group_id TEXT NOT NULL REFERENCES sync_groups(group_id),
  device_id TEXT NOT NULL CHECK(length(device_id)=64),
  public_jwk TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY(group_id,device_id)
);
CREATE TABLE IF NOT EXISTS sync_revocations (
  group_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  revoked_by TEXT NOT NULL,
  revoked_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY(group_id,device_id),
  FOREIGN KEY(group_id,device_id) REFERENCES sync_devices(group_id,device_id)
);
-- Preserve old ciphertext across revocations. Only future writes use the new epoch.
CREATE TRIGGER IF NOT EXISTS sync_rotate_epoch AFTER INSERT ON sync_revocations
BEGIN
  UPDATE sync_groups SET epoch=epoch+1 WHERE group_id=NEW.group_id;
END;
CREATE TABLE IF NOT EXISTS sync_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64),
  epoch INTEGER NOT NULL CHECK(epoch>0),
  iv TEXT NOT NULL CHECK(length(iv)=16),
  ciphertext TEXT NOT NULL CHECK(length(ciphertext) BETWEEN 24 AND 174763),
  submitted_by TEXT NOT NULL,
  received_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(group_id,event_id),
  UNIQUE(group_id,epoch,iv),
  FOREIGN KEY(group_id,submitted_by) REFERENCES sync_devices(group_id,device_id)
);
CREATE INDEX IF NOT EXISTS sync_group_seq ON sync_events(group_id,seq);
CREATE TABLE IF NOT EXISTS sync_checkpoints (
  group_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  acknowledged_seq INTEGER NOT NULL CHECK(acknowledged_seq>=0),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY(group_id,device_id),
  FOREIGN KEY(group_id,device_id) REFERENCES sync_devices(group_id,device_id)
);
-- A constraint failure aborts the entire D1 batch, including any subsequent writes.
CREATE TABLE IF NOT EXISTS sync_nonces (
  group_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  allowed INTEGER NOT NULL CONSTRAINT rally_authorized CHECK(allowed=1),
  PRIMARY KEY(group_id,device_id,nonce)
);
CREATE INDEX IF NOT EXISTS sync_nonce_expiry ON sync_nonces(expires_at);
CREATE VIEW IF NOT EXISTS sync_active_devices AS
 SELECT d.group_id,d.device_id,d.public_jwk,g.owner_id,g.epoch
 FROM sync_devices d JOIN sync_groups g ON g.group_id=d.group_id
 JOIN sync_enrollments a ON a.group_id=g.group_id AND a.owner_id=g.owner_id
 WHERE a.enabled=1 AND NOT EXISTS (
   SELECT 1 FROM sync_revocations r WHERE r.group_id=d.group_id AND r.device_id=d.device_id
 );
