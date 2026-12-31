-- A pending request does not confer membership or grant sync access.
CREATE TABLE IF NOT EXISTS sync_exchange (
 group_id TEXT NOT NULL REFERENCES sync_groups(group_id),
 device_id TEXT NOT NULL CHECK(length(device_id)=64),
 request TEXT NOT NULL CHECK(length(request) BETWEEN 100 AND 2048),
 expires_at INTEGER NOT NULL,
 reply TEXT CHECK(length(reply) BETWEEN 100 AND 16384),
 reply_epoch INTEGER,
 PRIMARY KEY(group_id,device_id)
);
CREATE INDEX IF NOT EXISTS sync_exchange_expiry ON sync_exchange(expires_at);
CREATE TRIGGER IF NOT EXISTS sync_exchange_limit AFTER INSERT ON sync_exchange
BEGIN
 SELECT RAISE(ABORT,'rally_exchange_limit') WHERE
  (SELECT count(*) FROM sync_exchange WHERE group_id=NEW.group_id)>64;
END;
CREATE TRIGGER IF NOT EXISTS sync_exchange_revoke AFTER INSERT ON sync_revocations
BEGIN
 DELETE FROM sync_exchange WHERE group_id=NEW.group_id AND device_id=NEW.device_id;
 UPDATE sync_exchange SET reply=NULL,reply_epoch=NULL WHERE group_id=NEW.group_id AND reply IS NOT NULL;
END;
