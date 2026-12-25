CREATE TABLE envelopes (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    topic CHAR(64) NOT NULL CHECK (topic ~ '^[0-9a-f]{64}$'),
    payload TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX envelopes_topic_id_idx ON envelopes (topic, id);
CREATE INDEX envelopes_expires_at_idx ON envelopes (expires_at);

COMMENT ON TABLE envelopes IS 'Encrypted envelopes waiting to be fetched. The relay cannot read payload';
COMMENT ON COLUMN envelopes.id IS 'Also the paging cursor: ids only grow, so "after N" is stable';
COMMENT ON COLUMN envelopes.topic IS 'SHA-256 hex of the recipient inbox label';
COMMENT ON COLUMN envelopes.payload IS 'The sealed envelope as JSON text, kept byte for byte';
COMMENT ON COLUMN envelopes.expires_at IS 'After this the envelope is no longer served and may be deleted';
