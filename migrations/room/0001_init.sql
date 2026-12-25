-- CallRoom rooms
CREATE TABLE IF NOT EXISTS rooms (
  id               TEXT PRIMARY KEY,              -- random URL-safe short id
  name             TEXT NOT NULL,
  max_participants INTEGER NOT NULL
                   CHECK (max_participants BETWEEN 2 AND 4),
  password_hash    TEXT,                          -- optional PBKDF2 hash
  password_salt    TEXT,                          -- paired with password_hash
  created_by       TEXT NOT NULL,                 -- creator user id
  admin_user_id    TEXT NOT NULL,                 -- current admin user id
  status           TEXT NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active', 'closed')),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  closed_at        TEXT
);

CREATE INDEX IF NOT EXISTS idx_rooms_status_created
  ON rooms (status, created_at DESC);

-- Room participants
CREATE TABLE IF NOT EXISTS room_participants (
  room_id    TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  email      TEXT NOT NULL,                       -- display snapshot
  role       TEXT NOT NULL DEFAULT 'member'
             CHECK (role IN ('admin', 'member')),
  join_order INTEGER NOT NULL,                    -- join sequence starting at 1
  joined_at  TEXT NOT NULL,
  left_at    TEXT,                                -- NULL means still in the room
  PRIMARY KEY (room_id, user_id),
  UNIQUE (room_id, join_order)
);

CREATE INDEX IF NOT EXISTS idx_room_participants_room_order
  ON room_participants (room_id, join_order);

CREATE INDEX IF NOT EXISTS idx_room_participants_user_active
  ON room_participants (user_id, left_at);
