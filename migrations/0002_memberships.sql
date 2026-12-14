CREATE TABLE IF NOT EXISTS members (space TEXT NOT NULL, email TEXT NOT NULL, address TEXT NOT NULL, role TEXT NOT NULL, state TEXT NOT NULL, invitedBy TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(space,email), UNIQUE(space,address));
CREATE INDEX IF NOT EXISTS membership_identity ON members(email,state);
CREATE TABLE IF NOT EXISTS agent_spaces (subject TEXT NOT NULL, client TEXT NOT NULL, space TEXT NOT NULL, PRIMARY KEY(subject,client));
CREATE TABLE IF NOT EXISTS rooms (space TEXT NOT NULL, name TEXT NOT NULL, createdBy TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(space,name));
CREATE TABLE IF NOT EXISTS quotas (bucket TEXT PRIMARY KEY, until INTEGER NOT NULL, used INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS membership_history (space TEXT NOT NULL, actor TEXT NOT NULL, event TEXT NOT NULL, target TEXT NOT NULL, at INTEGER NOT NULL);
