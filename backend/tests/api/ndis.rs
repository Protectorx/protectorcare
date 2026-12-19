//! `provider-portal` and `ndis-admin`: the NDIS provider layer, end to end through `/functions/v1`.

use crate::common;

use axum::http::StatusCode;
use common::*;
use protectorcare_api::AppState;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

struct World {
    state: AppState,
    admin: PgPool,
}

struct Person {
    id: Uuid,
    email: String,
    token: String,
    session: Uuid,
}

async fn world() -> World {
    world_with(3).await
}

async fn world_with(connections: u32) -> World {
    World {
        state: state(connections).await,
        admin: admin().await,
    }
}

impl World {
    async fn tenant(&self) -> Uuid {
        let tenant = Uuid::new_v4();
        sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'NDIS Test', $2)")
            .bind(tenant)
            .bind(format!("ndis-{tenant}"))
            .execute(&self.admin)
            .await
            .unwrap();
        tenant
    }

    /// A signed-in login in `tenant` (or none) holding `roles`.
    async fn person(&self, tenant: Option<Uuid>, roles: &[&str]) -> Person {
        let (account, session) = live_session(&self.admin).await;
        sqlx::query("update public.profiles set tenant_id = $2 where id = $1")
            .bind(account.id)
            .bind(tenant)
            .execute(&self.admin)
            .await
            .unwrap();
        for role in roles {
            sqlx::query("insert into public.user_roles (user_id, role) values ($1, $2::app_role)")
                .bind(account.id)
                .bind(role)
                .execute(&self.admin)
                .await
                .unwrap();
        }
        Person {
            id: account.id,
            email: account.email,
            token: sign(&claims(account.id, session), SECRET),
            session,
        }
    }

    async fn client(&self, tenant: Uuid, name: &str) -> Uuid {
        let (id,): (Uuid,) = sqlx::query_as(
            "insert into public.clients (tenant_id, name, ndis_number_mask) values ($1, $2, '*****1234') returning id",
        )
        .bind(tenant)
        .bind(name)
        .fetch_one(&self.admin)
        .await
        .unwrap();
        id
    }

    async fn provider(&self, name: &str) -> Uuid {
        let (id,): (Uuid,) = sqlx::query_as(
            "insert into ndis.providers (entity_name, kind, supplier_type, status) \
             values ($1, 'subcontractor', 'organisation', 'active') returning id",
        )
        .bind(name)
        .fetch_one(&self.admin)
        .await
        .unwrap();
        id
    }

    async fn ndis_admin(&self, token: Option<&str>, body: Value) -> (StatusCode, Value) {
        call(&self.state, "POST", "/functions/v1/ndis-admin", token, Some(body)).await
    }

    async fn active_allocations(&self, provider: Uuid) -> Vec<Uuid> {
        sqlx::query_scalar(
            "select participant_id from ndis.provider_allocations where provider_id = $1 and status = 'active' order by participant_id",
        )
        .bind(provider)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }
}

fn unique(name: &str) -> String {
    format!("{name} {}", Uuid::new_v4().simple())
}

#[tokio::test]
async fn the_provider_portal_shows_only_the_callers_provider() {
    let w = world().await;
    let tenant = w.tenant().await;
    let (alice, bob) = (
        w.client(tenant, "Alice Allocated").await,
        w.client(tenant, "Bob Elsewhere").await,
    );
    let (mine, theirs) = (w.provider(&unique("Mine")).await, w.provider(&unique("Theirs")).await);
    for (provider, participant) in [(mine, alice), (theirs, bob)] {
        sqlx::query(
            "insert into ndis.provider_allocations (provider_id, participant_id, status) values ($1, $2, 'active')",
        )
        .bind(provider)
        .bind(participant)
        .execute(&w.admin)
        .await
        .unwrap();
    }
    let member = w.person(None, &["provider"]).await;
    sqlx::query("insert into ndis.provider_users (user_id, provider_id, role) values ($1, $2, 'provider_admin')")
        .bind(member.id)
        .bind(mine)
        .execute(&w.admin)
        .await
        .unwrap();

    let (status, out) = call(
        &w.state,
        "POST",
        "/functions/v1/provider-portal",
        Some(&member.token),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["provider"]["id"], json!(mine));
    let participants: Vec<&Value> = out["participants"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| &p["participant_id"])
        .collect();
    assert_eq!(participants, vec![&json!(alice)], "only its own allocated participants");
    assert_eq!(
        out["participants"][0]["ndis_number"], "*****1234",
        "the masked number only"
    );
    assert_eq!(out["remittances"], json!([]));

    // a login that is no provider's
    let stranger = w.person(Some(tenant), &["company_admin"]).await;
    let (status, out) = call(
        &w.state,
        "POST",
        "/functions/v1/provider-portal",
        Some(&stranger.token),
        Some(json!({})),
    )
    .await;
    assert_eq!(
        (status, out),
        (StatusCode::OK, json!({ "provider": null, "participants": [] }))
    );
}

#[tokio::test]
async fn the_provider_portal_needs_a_live_session() {
    let w = world().await;
    let member = w.person(None, &[]).await;
    for token in [None, Some(ANON_KEY), Some("not-a-token")] {
        let (status, out) = call(
            &w.state,
            "POST",
            "/functions/v1/provider-portal",
            token,
            Some(json!({})),
        )
        .await;
        assert_eq!(
            (status, out),
            (StatusCode::UNAUTHORIZED, json!({ "error": "unauthenticated" })),
            "{token:?}"
        );
    }
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(member.session)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, out) = call(
        &w.state,
        "POST",
        "/functions/v1/provider-portal",
        Some(&member.token),
        Some(json!({})),
    )
    .await;
    assert_eq!(
        (status, out),
        (StatusCode::UNAUTHORIZED, json!({ "error": "unauthenticated" })),
        "signed out"
    );
}

#[tokio::test]
async fn ndis_admin_is_for_platform_administrators_only() {
    let w = world().await;
    let tenant = w.tenant().await;
    for roles in [&["company_admin"][..], &["manager", "employee"], &[]] {
        let p = w.person(Some(tenant), roles).await;
        let (status, out) = w.ndis_admin(Some(&p.token), json!({ "action": "overview" })).await;
        assert_eq!(
            (status, out),
            (StatusCode::FORBIDDEN, json!({ "error": "forbidden" })),
            "{roles:?}"
        );
    }
    let (status, out) = w.ndis_admin(None, json!({ "action": "overview" })).await;
    assert_eq!(
        (status, out),
        (StatusCode::UNAUTHORIZED, json!({ "error": "unauthenticated" }))
    );

    let platform = w.person(Some(tenant), &["platform_admin"]).await;
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(platform.session)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, _) = w
        .ndis_admin(Some(&platform.token), json!({ "action": "overview" }))
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "a platform admin who has signed out");

    // nothing was created by any refused call
    let platform = w.person(Some(tenant), &["platform_admin"]).await;
    let name = unique("Refused Pty Ltd");
    let worker = w.person(Some(tenant), &["employee"]).await;
    let (status, _) = w
        .ndis_admin(
            Some(&worker.token),
            json!({ "action": "create_provider", "entity_name": name }),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (n,): (i64,) = sqlx::query_as("select count(*) from ndis.providers where entity_name = $1")
        .bind(&name)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(n, 0);
    let (status, out) = w.ndis_admin(Some(&platform.token), json!({ "action": "rm -rf" })).await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "unknown_action" }))
    );
    let (status, out) = call(
        &w.state,
        "POST",
        "/functions/v1/ndis-admin",
        Some(&platform.token),
        None,
    )
    .await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "unknown_action" })),
        "no body"
    );
}

#[tokio::test]
async fn a_platform_administrator_manages_providers_and_allocations() {
    let w = world().await;
    let tenant = w.tenant().await;
    let platform = w.person(Some(tenant), &["platform_admin"]).await;
    let token = Some(platform.token.as_str());
    let name = unique("Northside Supports");

    // create
    let (status, out) = w
        .ndis_admin(token, json!({ "action": "create_provider", "entity_name": format!("  {name} "), "abn": "51824753556", "kind": "marketplace" }))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let provider: Uuid = out["id"].as_str().unwrap().parse().unwrap();
    let row: (String, Option<String>, String, String) =
        sqlx::query_as("select entity_name, abn, kind::text, supplier_type::text from ndis.providers where id = $1")
            .bind(provider)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert_eq!(
        row,
        (
            name.clone(),
            Some("51824753556".into()),
            "marketplace".into(),
            "organisation".into()
        )
    );
    // with no kind and no supplier type: an organisation, subcontracting
    let (status, out) = w
        .ndis_admin(
            token,
            json!({ "action": "create_provider", "entity_name": unique("Defaults") }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let defaults: (String, String, Option<String>) =
        sqlx::query_as("select kind::text, supplier_type::text, abn from ndis.providers where id = $1::uuid")
            .bind(out["id"].as_str().unwrap())
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert_eq!(defaults, ("subcontractor".into(), "organisation".into(), None));
    for bad in [
        json!({ "action": "create_provider", "entity_name": "   " }),
        json!({ "action": "create_provider", "entity_name": "X", "kind": "umbrella" }),
        json!({ "action": "create_provider", "entity_name": "X", "supplier_type": "trust" }),
    ] {
        let (status, out) = w.ndis_admin(token, bad.clone()).await;
        assert_eq!(
            (status, &out["error"]),
            (StatusCode::BAD_REQUEST, &json!("invalid_request")),
            "{bad}"
        );
    }

    // link a login by its email; an unknown email is said so
    let member = w.person(None, &[]).await;
    let (status, out) = w
        .ndis_admin(
            token,
            json!({ "action": "link_user", "provider_id": provider, "email": member.email.to_uppercase() }),
        )
        .await;
    assert_eq!((status, out), (StatusCode::OK, json!({ "ok": true })));
    let (status, out) = w
        .ndis_admin(
            token,
            json!({ "action": "link_user", "provider_id": provider, "email": "nobody@example.test" }),
        )
        .await;
    assert_eq!(
        (status, out),
        (
            StatusCode::OK,
            json!({ "ok": false, "error": "no_user_with_that_email" })
        )
    );

    // the picker lists the platform admin's own organisation's participants, masked
    let ours = w.client(tenant, "Zed Ours").await;
    let other_tenant = w.tenant().await;
    let foreign = w.client(other_tenant, "Foreign Participant").await;
    w.person(Some(other_tenant), &["company_admin"]).await; // an organisation with people in it
    let (status, out) = w.ndis_admin(token, json!({ "action": "allocatable_clients" })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        out["clients"],
        json!([{ "id": ours, "name": "Zed Ours", "ndis_number": "*****1234" }])
    );

    // allocate: ours only
    let (status, out) = w
        .ndis_admin(
            token,
            json!({ "action": "allocate", "provider_id": provider, "participant_id": foreign }),
        )
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::NOT_FOUND, json!({ "error": "participant_not_found" }))
    );
    let (status, out) = w
        .ndis_admin(
            token,
            json!({ "action": "allocate", "provider_id": provider, "participant_id": "' or 1=1 --" }),
        )
        .await;
    assert_eq!(
        (status, &out["error"]),
        (StatusCode::BAD_REQUEST, &json!("invalid_request"))
    );
    assert!(w.active_allocations(provider).await.is_empty());
    let (status, out) = w
        .ndis_admin(
            token,
            json!({ "action": "allocate", "provider_id": provider, "participant_id": ours }),
        )
        .await;
    assert_eq!((status, out), (StatusCode::OK, json!({ "ok": true })));
    assert_eq!(w.active_allocations(provider).await, vec![ours]);
    let (by,): (Option<Uuid>,) =
        sqlx::query_as("select allocated_by from ndis.provider_allocations where provider_id = $1")
            .bind(provider)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert_eq!(by, Some(platform.id), "recorded as allocated by the caller");

    // the overview shows it, with the linked login
    let (status, out) = w.ndis_admin(token, json!({ "action": "overview" })).await;
    assert_eq!(status, StatusCode::OK);
    let entry = out["providers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == json!(provider))
        .unwrap()
        .clone();
    assert_eq!(entry["users"], json!([member.email]));
    assert_eq!(entry["allocations"][0]["participant_id"], json!(ours));
    let allocation = entry["allocations"][0]["allocation_id"].clone();

    // the linked login now sees that participant in its portal
    let (_, portal) = call(
        &w.state,
        "POST",
        "/functions/v1/provider-portal",
        Some(&member.token),
        Some(json!({})),
    )
    .await;
    assert_eq!(portal["participants"][0]["participant_id"], json!(ours));

    // oversight lists the provider
    let (status, out) = w.ndis_admin(token, json!({ "action": "oversight" })).await;
    assert_eq!(status, StatusCode::OK);
    let row = out["oversight"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["provider_id"] == json!(provider))
        .unwrap()
        .clone();
    assert_eq!(
        (row["entity_name"].as_str(), row["active_participants"].as_i64()),
        (Some(name.as_str()), Some(1))
    );

    // end it
    let (status, out) = w
        .ndis_admin(
            token,
            json!({ "action": "end_allocation", "allocation_id": allocation }),
        )
        .await;
    assert_eq!((status, out), (StatusCode::OK, json!({ "ok": true })));
    assert!(w.active_allocations(provider).await.is_empty());
    let (_, portal) = call(
        &w.state,
        "POST",
        "/functions/v1/provider-portal",
        Some(&member.token),
        Some(json!({})),
    )
    .await;
    assert_eq!(portal["participants"], json!([]));
}

#[tokio::test]
async fn a_platform_administrator_without_an_organisation_has_no_participants_to_allocate() {
    let w = world().await;
    let platform = w.person(None, &["platform_admin"]).await;
    let (status, out) = w
        .ndis_admin(Some(&platform.token), json!({ "action": "allocatable_clients" }))
        .await;
    assert_eq!((status, out), (StatusCode::OK, json!({ "clients": [] })));
    // nor any to allocate: having no organisation is not leave to allocate anyone's
    let tenant = w.tenant().await;
    let participant = w.client(tenant, "Someone Else's").await;
    w.person(Some(tenant), &["company_admin"]).await;
    let provider = w.provider(&unique("Orphan")).await;
    let (status, out) = w
        .ndis_admin(
            Some(&platform.token),
            json!({ "action": "allocate", "provider_id": provider, "participant_id": participant }),
        )
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::NOT_FOUND, json!({ "error": "participant_not_found" }))
    );
    assert!(w.active_allocations(provider).await.is_empty());
}

#[tokio::test]
async fn ndis_admin_refuses_tokens_it_does_not_accept() {
    let w = world().await;
    for token in [ANON_KEY, "not-a-token"] {
        let (status, out) = w.ndis_admin(Some(token), json!({ "action": "overview" })).await;
        assert_eq!(
            (status, out),
            (StatusCode::UNAUTHORIZED, json!({ "error": "unauthenticated" })),
            "{token}"
        );
    }
    // a platform administrator's account that has been banned
    let platform = w.person(None, &["platform_admin"]).await;
    sqlx::query("update auth.users set banned_until = now() + interval '1 day' where id = $1")
        .bind(platform.id)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, _) = w
        .ndis_admin(Some(&platform.token), json!({ "action": "overview" }))
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn ndis_admin_answers_the_databases_own_refusals() {
    let w = world().await;
    let tenant = w.tenant().await;
    let platform = w.person(Some(tenant), &["platform_admin"]).await;
    let token = Some(platform.token.as_str());
    let participant = w.client(tenant, "Pat Participant").await;

    // a provider that does not exist
    let (status, out) = w
        .ndis_admin(
            token,
            json!({ "action": "allocate", "provider_id": Uuid::new_v4(), "participant_id": participant }),
        )
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::NOT_FOUND, json!({ "error": "provider_not_found" }))
    );
    let (status, out) = w
        .ndis_admin(
            token,
            json!({ "action": "link_user", "provider_id": Uuid::new_v4(), "email": platform.email }),
        )
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::NOT_FOUND, json!({ "error": "provider_not_found" }))
    );

    // a subcontractor whose onboarding was suspended cannot be given participants. (Recorded with the schema's
    // own triggers off: they insist on a platform organisation, which the shared test database does not have.
    // The trigger that refuses the allocation runs as normal.)
    let provider = w.provider(&unique("Suspended")).await;
    let mut fixture = w.admin.begin().await.unwrap();
    sqlx::query("set local session_replication_role = replica")
        .execute(&mut *fixture)
        .await
        .unwrap();
    sqlx::query(
        "insert into public.business_entities (tenant_id, entity_type, legal_name, provider_id, onboarding_status) \
         values ($1, 'provider', 'Suspended Pty Ltd', $2, 'suspended')",
    )
    .bind(tenant)
    .bind(provider)
    .execute(&mut *fixture)
    .await
    .unwrap();
    fixture.commit().await.unwrap();
    let (status, out) = w
        .ndis_admin(
            token,
            json!({ "action": "allocate", "provider_id": provider, "participant_id": participant }),
        )
        .await;
    assert_eq!(
        (status, &out["error"]),
        (StatusCode::CONFLICT, &json!("subcontractor_not_onboarded")),
        "{out}"
    );
    assert!(w.active_allocations(provider).await.is_empty());

    // ids that are not ids
    for body in [
        json!({ "action": "link_user", "provider_id": "x", "email": platform.email }),
        json!({ "action": "end_allocation", "allocation_id": 7 }),
        json!({ "action": "allocate", "provider_id": provider }),
    ] {
        let (status, out) = w.ndis_admin(token, body.clone()).await;
        assert_eq!(
            (status, &out["error"]),
            (StatusCode::BAD_REQUEST, &json!("invalid_request")),
            "{body}"
        );
    }
}

#[tokio::test]
async fn an_archived_participant_is_neither_listed_nor_allocated() {
    let w = world().await;
    let tenant = w.tenant().await;
    let platform = w.person(Some(tenant), &["platform_admin"]).await;
    let token = Some(platform.token.as_str());
    let archived = w.client(tenant, "Archie Archived").await;
    sqlx::query("update public.clients set deleted_at = now() where id = $1")
        .bind(archived)
        .execute(&w.admin)
        .await
        .unwrap();
    let (_, out) = w.ndis_admin(token, json!({ "action": "allocatable_clients" })).await;
    assert_eq!(out, json!({ "clients": [] }));
    let provider = w.provider(&unique("Archive Test")).await;
    let (status, out) = w
        .ndis_admin(
            token,
            json!({ "action": "allocate", "provider_id": provider, "participant_id": archived }),
        )
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::NOT_FOUND, json!({ "error": "participant_not_found" }))
    );
}

#[tokio::test]
async fn every_provider_kind_and_supplier_type_the_schema_knows_is_accepted() {
    let w = world().await;
    let platform = w.person(None, &["platform_admin"]).await;
    let (kinds, types): (Vec<String>, Vec<String>) = sqlx::query_as(
        "select enum_range(null::ndis.provider_kind)::text[], enum_range(null::ndis.provider_supplier_type)::text[]",
    )
    .fetch_one(&w.admin)
    .await
    .unwrap();
    for kind in &kinds {
        for supplier_type in &types {
            let body = json!({ "action": "create_provider", "entity_name": unique("Kinds"), "kind": kind, "supplier_type": supplier_type });
            let (status, out) = w.ndis_admin(Some(&platform.token), body).await;
            assert_eq!(status, StatusCode::OK, "{kind} {supplier_type}: {out}");
        }
    }
}

#[tokio::test]
async fn nothing_of_the_service_lingers_on_the_connection() {
    let w = world_with(1).await; // one pooled connection: whatever is left on it would show
    let settings = |state: &AppState| {
        let pool = state.pool.clone();
        async move {
            sqlx::query_as::<_, (String, String, String, String, String)>(
                "select current_setting('role'), current_user::text, current_setting('lock_timeout'), \
                        current_setting('statement_timeout'), coalesce(current_setting('request.jwt.claims', true), '')",
            )
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    let before = settings(&w.state).await;
    assert_eq!((before.0.as_str(), before.1.as_str()), ("none", "authenticator"));
    let tenant = w.tenant().await;
    let platform = w.person(Some(tenant), &["platform_admin"]).await;
    let worker = w.person(Some(tenant), &["employee"]).await;
    let foreign = w.client(w.tenant().await, "Elsewhere").await;
    let provider = w.provider(&unique("Lingers")).await;
    let calls = [
        (&platform.token, json!({ "action": "overview" }), StatusCode::OK),
        (&worker.token, json!({ "action": "overview" }), StatusCode::FORBIDDEN),
        (
            &platform.token,
            json!({ "action": "allocate", "provider_id": provider, "participant_id": foreign }),
            StatusCode::NOT_FOUND,
        ),
    ];
    for (token, body, expected) in calls {
        let (status, _) = w.ndis_admin(Some(token), body).await;
        assert_eq!(status, expected);
        assert_eq!(settings(&w.state).await, before);
    }
    let (status, _) = call(
        &w.state,
        "POST",
        "/functions/v1/provider-portal",
        Some(&worker.token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(settings(&w.state).await, before);
}
