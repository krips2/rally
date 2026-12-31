-- Only newly enrolled groups are metered. No existing group is backfilled.
-- The quota row and the owner binding are committed in the same D1 batch.
CREATE TABLE IF NOT EXISTS sync_auto_limits (
  group_id TEXT PRIMARY KEY CHECK(length(group_id)=64),
  owner_id TEXT NOT NULL CHECK(length(owner_id)=64),
  key_tag TEXT NOT NULL CHECK(length(key_tag)=64),
  stored_bytes INTEGER NOT NULL DEFAULT 0,
  record_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sync_auto_owner ON sync_auto_limits(owner_id);
CREATE TRIGGER IF NOT EXISTS sync_auto_capacity AFTER INSERT ON sync_auto_limits
BEGIN
  SELECT RAISE(ABORT,'rally_owner_limit') WHERE
    (SELECT count(*) FROM sync_auto_limits WHERE owner_id=NEW.owner_id)>10;
  SELECT RAISE(ABORT,'rally_group_limit') WHERE
    (SELECT count(*) FROM sync_auto_limits)>50;
END;
CREATE TRIGGER IF NOT EXISTS sync_auto_storage AFTER INSERT ON sync_events
WHEN EXISTS (SELECT 1 FROM sync_auto_limits WHERE group_id=NEW.group_id)
BEGIN
  UPDATE sync_auto_limits SET stored_bytes=stored_bytes+length(NEW.ciphertext),
    record_count=record_count+1 WHERE group_id=NEW.group_id;
  SELECT RAISE(ABORT,'rally_storage_limit') WHERE EXISTS (
    SELECT 1 FROM sync_auto_limits WHERE group_id=NEW.group_id
    AND (stored_bytes>5242880 OR record_count>10000)
  );
END;
CREATE TRIGGER IF NOT EXISTS sync_auto_devices AFTER INSERT ON sync_devices
WHEN EXISTS (SELECT 1 FROM sync_auto_limits WHERE group_id=NEW.group_id)
BEGIN
  SELECT RAISE(ABORT,'rally_device_limit') WHERE
    (SELECT count(*) FROM sync_devices WHERE group_id=NEW.group_id)>32;
END;
