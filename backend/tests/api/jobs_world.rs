//! Organisations, people and a stand-in for outside addresses, for the scheduled jobs' tests (`rate_watch`,
//! `provider_register`, `workflows`). Every organisation's slug and every login's email starts with `jobs-`, so
//! what these tests leave in the shared development database is known for theirs, and only that is taken away.
#![allow(dead_code)]

use crate::common::{SECRET, claims, config, sign, state_with};
use axum::body::Bytes;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, Uri};
use protectorcare_api::AppState;
use protectorcare_api::webhooks::TestNetwork;
use sqlx::PgPool;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Mutex;
use std::time::Duration;
use uuid::Uuid;

/// What a path answers: status, headers, body.
pub type Answer = (u16, Vec<(String, String)>, Vec<u8>);

/// A web server in this process standing in for addresses outside: what each path answers, and what it was
/// asked.
#[derive(Default)]
pub struct Site {
    /// Path to answers: status, headers, body. With more than one answer they are given in turn, the last one from
    /// then on.
    pub answers: Mutex<HashMap<String, Vec<Answer>>>,
    /// Paths that wait this long before answering.
    pub slow: Mutex<HashMap<String, Duration>>,
    /// What arrived: method, path, headers, body.
    pub seen: Mutex<Vec<(String, String, HeaderMap, Bytes)>>,
}

impl Site {
    pub fn answer(&self, path: &str, status: u16, body: impl Into<Vec<u8>>) {
        self.answers
            .lock()
            .unwrap()
            .insert(path.into(), vec![(status, Vec::new(), body.into())]);
    }

    pub fn answers(&self, path: &str, answers: Vec<(u16, Vec<u8>)>) {
        self.answers.lock().unwrap().insert(
            path.into(),
            answers.into_iter().map(|(s, b)| (s, Vec::new(), b)).collect(),
        );
    }

    pub fn redirect(&self, path: &str, status: u16, to: &str) {
        self.answers.lock().unwrap().insert(
            path.into(),
            vec![(status, vec![("location".into(), to.into())], Vec::new())],
        );
    }

    pub fn asked(&self, path: &str) -> usize {
        self.seen
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, p, _, _)| p == path)
            .count()
    }

    pub fn requests(&self) -> Vec<(String, String, HeaderMap, Bytes)> {
        self.seen.lock().unwrap().clone()
    }
}

pub async fn serve(site: std::sync::Arc<Site>) -> SocketAddr {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let router = axum::Router::new().fallback(move |method: Method, uri: Uri, headers: HeaderMap, body: Bytes| {
        let site = site.clone();
        async move {
            let path = uri.path().to_string();
            site.seen
                .lock()
                .unwrap()
                .push((method.to_string(), path.clone(), headers, body));
            let wait = site.slow.lock().unwrap().get(&path).copied();
            if let Some(wait) = wait {
                tokio::time::sleep(wait).await;
            }
            let answer = site.answers.lock().unwrap().get_mut(&path).map(|answers| {
                if answers.len() > 1 {
                    answers.remove(0)
                } else {
                    answers[0].clone()
                }
            });
            let (status, extra, body) = answer.unwrap_or((404, Vec::new(), Vec::new()));
            let mut headers = HeaderMap::new();
            for (name, value) in extra {
                headers.insert(
                    axum::http::HeaderName::from_bytes(name.as_bytes()).unwrap(),
                    HeaderValue::from_str(&value).unwrap(),
                );
            }
            (StatusCode::from_u16(status).unwrap(), headers, body)
        }
    });
    let router = router.layer(axum::extract::DefaultBodyLimit::disable());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    address
}

pub struct Person {
    pub id: Uuid,
    pub email: String,
    pub token: String,
    pub session: Uuid,
}

pub struct World {
    pub state: AppState,
    pub admin: PgPool,
    /// A tag unique to this test, for names.
    pub tag: String,
    tenants: Mutex<Vec<Uuid>>,
    users: Mutex<Vec<Uuid>>,
}

impl World {
    /// The service, with outside addresses as `network` says.
    pub async fn new(network: TestNetwork) -> Self {
        let mut config = config();
        config.test_network = Some(network);
        Self {
            state: state_with(config, 6).await,
            admin: crate::common::admin().await,
            tag: Uuid::new_v4().simple().to_string()[..12].to_string(),
            tenants: Mutex::default(),
            users: Mutex::default(),
        }
    }

    /// Run with the schema's triggers off: a role granted would otherwise go into the role history, which can
    /// never be removed again.
    pub async fn quietly(&self, sql: &str, ids: &[Uuid], texts: &[&str]) {
        let mut tx = self.admin.begin().await.unwrap();
        sqlx::query("set local session_replication_role = replica")
            .execute(&mut *tx)
            .await
            .unwrap();
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql.to_string()));
        for id in ids {
            q = q.bind(*id);
        }
        for text in texts {
            q = q.bind(*text);
        }
        q.execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
    }

    /// An organisation (`jobs-<id>`), taken away at the end.
    pub async fn tenant(&self, name: &str) -> Uuid {
        let id = Uuid::new_v4();
        self.tenants.lock().unwrap().push(id);
        self.quietly(
            "insert into public.tenants (id, name, slug) values ($1, $2, 'jobs-' || $1::text)",
            &[id],
            &[name],
        )
        .await;
        id
    }

    /// A signed-in person with a live session, in `tenant`, holding `roles`.
    pub async fn person(&self, tenant: Option<Uuid>, roles: &[&str]) -> Person {
        let id = Uuid::new_v4();
        let email = format!("jobs-{id}@example.test");
        self.users.lock().unwrap().push(id);
        sqlx::query(
            "insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at) \
             values ($1, 'authenticated', 'authenticated', $2, 'x', now(), '{\"full_name\":\"Jobs Test\"}', now(), now())",
        )
        .bind(id)
        .bind(&email)
        .execute(&self.admin)
        .await
        .unwrap();
        let session = Uuid::new_v4();
        sqlx::query(
            "insert into auth.sessions (id, user_id, idle_expires_at, expires_at) \
             values ($1, $2, now() + interval '1 day', now() + interval '7 days')",
        )
        .bind(session)
        .bind(id)
        .execute(&self.admin)
        .await
        .unwrap();
        match tenant {
            Some(tenant) => {
                self.quietly(
                    "update public.profiles set tenant_id = $2 where id = $1",
                    &[id, tenant],
                    &[],
                )
                .await
            }
            None => {
                self.quietly("update public.profiles set tenant_id = null where id = $1", &[id], &[])
                    .await
            }
        }
        for role in roles {
            self.quietly(
                "insert into public.user_roles (user_id, role) values ($1, $2::app_role)",
                &[id],
                &[role],
            )
            .await;
        }
        Person {
            id,
            email,
            token: sign(&claims(id, session), SECRET),
            session,
        }
    }

    pub async fn sign_out(&self, person: &Person) {
        sqlx::query("delete from auth.sessions where id = $1")
            .bind(person.session)
            .execute(&self.admin)
            .await
            .unwrap();
    }

    /// The notifications a person has: (title, message, link), oldest first.
    pub async fn notifications(&self, person: Uuid) -> Vec<(String, Option<String>, Option<String>)> {
        sqlx::query_as(
            "select title, message, link from public.notifications where user_id = $1 order by created_at, id",
        )
        .bind(person)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// Make one of this test's organisations the platform organisation, for as long as the guard lives. Another
    /// session's may be there for a moment, so this waits its turn; one a stopped test of this file left behind
    /// long ago is unflagged.
    pub async fn platform(&self, tenant: Uuid) -> Unflag {
        sqlx::query(
            "update public.tenants set is_platform = false \
              where is_platform and slug like 'jobs-%' and created_at < now() - interval '15 minutes'",
        )
        .execute(&self.admin)
        .await
        .unwrap();
        for _ in 0..120 {
            let flagged = sqlx::query(
                "update public.tenants set is_platform = true \
                  where id = $1 and not exists (select 1 from public.tenants where is_platform)",
            )
            .bind(tenant)
            .execute(&self.admin)
            .await;
            if flagged.is_ok_and(|done| done.rows_affected() == 1) {
                return Unflag(tenant);
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        panic!("another session's platform organisation stayed in the development database; try again");
    }

    /// Take away everything the test put in: every row of its organisations, in every table that has one, and
    /// its people.
    pub async fn done(self) {
        let tenants = self.tenants.lock().unwrap().clone();
        let users = self.users.lock().unwrap().clone();
        let tables: Vec<(String,)> = sqlx::query_as(
            "select c.table_name::text from information_schema.columns c \
               join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name \
              where c.table_schema = 'public' and c.column_name = 'tenant_id' and t.table_type = 'BASE TABLE' \
              order by 1",
        )
        .fetch_all(&self.admin)
        .await
        .unwrap();
        let mut tx = self.admin.begin().await.unwrap();
        sqlx::query("set local session_replication_role = replica")
            .execute(&mut *tx)
            .await
            .unwrap();
        for (table,) in tables {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "delete from public.\"{table}\" where tenant_id = any($1)"
            )))
            .bind(&tenants)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        sqlx::query("delete from pgmq.q_transactional_emails where message->>'tenant_id' = any($1::text[])")
            .bind(tenants.iter().map(Uuid::to_string).collect::<Vec<_>>())
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("delete from public.tenants where id = any($1)")
            .bind(&tenants)
            .execute(&mut *tx)
            .await
            .unwrap();
        for sql in [
            "delete from public.notifications where user_id = any($1)",
            "delete from public.user_roles where user_id = any($1)",
            "delete from public.profiles where id = any($1)",
            "delete from auth.sessions where user_id = any($1)",
            "delete from auth.users where id = any($1)",
        ] {
            sqlx::query(sqlx::AssertSqlSafe(sql))
                .bind(&users)
                .execute(&mut *tx)
                .await
                .unwrap();
        }
        tx.commit().await.unwrap();
    }
}

/// Takes the platform flag off the test's organisation when the test ends, also when it fails before its
/// clean-up, so that other sessions' tests are not kept waiting for the only platform organisation there may be.
pub struct Unflag(pub Uuid);

impl Drop for Unflag {
    fn drop(&mut self) {
        let id = self.0;
        let _ = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            runtime.block_on(async {
                let admin = crate::common::admin().await;
                let _ = sqlx::query("update public.tenants set is_platform = false where id = $1")
                    .bind(id)
                    .execute(&admin)
                    .await;
            });
        })
        .join();
    }
}
