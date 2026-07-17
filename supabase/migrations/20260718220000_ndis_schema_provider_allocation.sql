-- NDIS layer — dedicated `ndis` schema, allocation-based (NOT tenant-isolated).
-- Provider portal foundation: providers, login→provider mapping, participant
-- allocations, and the SEGREGATED affiliation table (ADR-002).
--
-- ADR-001: this schema is NOT added to the PostgREST exposed-schema list, so it has
-- ZERO REST exposure by construction. All access is via service-role edge functions.
-- anon/authenticated get no grants here; service_role (edge functions) is the boundary.
-- RLS is enabled + forced as defense-in-depth even though the schema is unexposed.
--
-- Participants are REUSED from public.clients (allocation.participant_id → clients.id).

BEGIN;

CREATE SCHEMA IF NOT EXISTS ndis;
-- Only service_role (edge functions) may use the schema. NOT anon/authenticated.
GRANT USAGE ON SCHEMA ndis TO service_role;

-- ── Enums ────────────────────────────────────────────────────────────────────
DO $$ BEGIN CREATE TYPE ndis.provider_supplier_type AS ENUM ('organisation','sole_trader');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE ndis.provider_status AS ENUM ('pending','active','suspended','offboarded');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The affiliation category the neutral payment engine must NEVER read (INV-N1).
DO $$ BEGIN CREATE TYPE ndis.affiliation_category AS ENUM ('marketplace','external','umbrella_self');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE ndis.allocation_status AS ENUM ('active','paused','ended');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── providers (subcontractor / referrer / marketplace entity) ────────────────
CREATE TABLE IF NOT EXISTS ndis.providers (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_name             text NOT NULL,
  abn                     text,
  supplier_type           ndis.provider_supplier_type NOT NULL DEFAULT 'organisation',
  ndis_registration_status text,           -- unregistered subcontractors are expected
  email                   text,
  phone                   text,
  address                 text,
  status                  ndis.provider_status NOT NULL DEFAULT 'pending',
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

-- ── provider_users (auth login → provider) ───────────────────────────────────
CREATE TABLE IF NOT EXISTS ndis.provider_users (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider_id uuid NOT NULL REFERENCES ndis.providers(id) ON DELETE CASCADE,
  role        text NOT NULL DEFAULT 'provider_admin',
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, provider_id)
);
CREATE INDEX IF NOT EXISTS provider_users_user_idx ON ndis.provider_users (user_id);

-- ── provider_allocations (provider ↔ participant) ────────────────────────────
-- The access primitive: Kol sees exactly the participants allocated to his provider.
CREATE TABLE IF NOT EXISTS ndis.provider_allocations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id    uuid NOT NULL REFERENCES ndis.providers(id) ON DELETE CASCADE,
  participant_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  status         ndis.allocation_status NOT NULL DEFAULT 'active',
  allocated_by   uuid,                      -- PRTCAS admin (auth.users.id)
  allocated_at   timestamptz NOT NULL DEFAULT now(),
  ended_at       timestamptz,
  notes          text
);
-- At most one active allocation of a participant to a given provider.
CREATE UNIQUE INDEX IF NOT EXISTS provider_allocations_active_uidx
  ON ndis.provider_allocations (provider_id, participant_id)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS provider_allocations_provider_idx ON ndis.provider_allocations (provider_id);

-- ── provider_affiliations (SEGREGATED — engine role gets NO grant, ADR-002) ──
CREATE TABLE IF NOT EXISTS ndis.provider_affiliations (
  provider_id uuid PRIMARY KEY REFERENCES ndis.providers(id) ON DELETE CASCADE,
  category    ndis.affiliation_category NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ── RLS: default-deny + force (defense-in-depth; real gate is the edge fn) ────
ALTER TABLE ndis.providers             ENABLE ROW LEVEL SECURITY;
ALTER TABLE ndis.providers             FORCE  ROW LEVEL SECURITY;
ALTER TABLE ndis.provider_users        ENABLE ROW LEVEL SECURITY;
ALTER TABLE ndis.provider_users        FORCE  ROW LEVEL SECURITY;
ALTER TABLE ndis.provider_allocations  ENABLE ROW LEVEL SECURITY;
ALTER TABLE ndis.provider_allocations  FORCE  ROW LEVEL SECURITY;
ALTER TABLE ndis.provider_affiliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ndis.provider_affiliations FORCE  ROW LEVEL SECURITY;

-- Grants: service_role only (edge functions). NOT the future engine/marketplace/drift
-- roles, and explicitly NOT on provider_affiliations for the engine role when it exists.
GRANT SELECT, INSERT, UPDATE, DELETE ON ndis.providers            TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ndis.provider_users       TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ndis.provider_allocations TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ndis.provider_affiliations TO service_role;

-- Future objects in this schema default to service_role only.
ALTER DEFAULT PRIVILEGES IN SCHEMA ndis GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO service_role;

COMMIT;

-- CONFIG CHECK (dashboard, not SQL): confirm the `ndis` schema is NOT in the project's
-- API "Exposed schemas" list (Settings → API). It must stay unexposed for ADR-001.
