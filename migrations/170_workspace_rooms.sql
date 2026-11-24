ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_kind_check;
ALTER TABLE channels ADD CONSTRAINT channels_kind_check CHECK (kind IN ('channel', 'dm', 'team', 'room'));
ALTER TABLE channels ADD COLUMN IF NOT EXISTS report_id UUID REFERENCES world_reports(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_channels_room_report ON channels (report_id) WHERE kind = 'room';
