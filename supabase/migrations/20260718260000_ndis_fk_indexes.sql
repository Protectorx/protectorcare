-- Cover the FK columns the provider-portal RPC joins per login (perf advisor 0001).
CREATE INDEX IF NOT EXISTS provider_allocations_participant_idx ON ndis.provider_allocations (participant_id);
CREATE INDEX IF NOT EXISTS provider_users_provider_idx          ON ndis.provider_users (provider_id);
