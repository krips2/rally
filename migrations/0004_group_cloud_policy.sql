-- No entry means the owner has not opened this group in a policy-aware client yet.
CREATE TABLE IF NOT EXISTS sync_group_policy (
 group_id TEXT PRIMARY KEY REFERENCES sync_groups(group_id),
 locator TEXT UNIQUE NOT NULL CHECK(length(locator)=64),
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
);
