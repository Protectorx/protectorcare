//! Organisations and people for the admin-forms tests (`trial-set-plan`, `submit-super-batch`,
//! `fetch-ndis-price-guide`, `submit-demo-request`), put in with the schema's triggers off and taken away again.
#![allow(dead_code)]

use crate::common::{SECRET, claims, live_session, sign};
use protectorcare_api::AppState;
use sqlx::PgPool;
use std::sync::Mutex;
use uuid::Uuid;

/// Taken by every test that flags the platform organisation (there may be only one) or needs there to be none:
/// `submit-demo-request`'s and `submit-form`'s, which share one test program and so take turns with each other too.
pub static PLATFORM: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// A value bound into a fixture statement.
pub enum Arg {
    Id(Uuid),
    MaybeId(Option<Uuid>),
    Text(String),
    MaybeText(Option<String>),
    Int(i32),
    Flag(bool),
}

pub struct Person {
    pub id: Uuid,
    pub token: String,
    pub session: Uuid,
}

pub struct World {
    pub state: AppState,
    pub admin: PgPool,
    tenants: Mutex<Vec<Uuid>>,
    users: Mutex<Vec<Uuid>>,
}

impl World {
    pub async fn new(state: AppState, admin: PgPool) -> Self {
        Self {
            state,
            admin,
            tenants: Mutex::default(),
            users: Mutex::default(),
        }
    }

    /// Run with the schema's triggers off: a new organisation would otherwise be seeded with rates and modules,
    /// and a role granted would be written to the role history, which can never be removed again.
    pub async fn raw(&self, sql: &str, binds: Vec<Arg>) {
        let mut tx = self.admin.begin().await.unwrap();
        sqlx::query("set local session_replication_role = replica")
            .execute(&mut *tx)
            .await
            .unwrap();
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql.to_string()));
        for bind in binds {
            q = match bind {
                Arg::Id(v) => q.bind(v),
                Arg::MaybeId(v) => q.bind(v),
                Arg::Text(v) => q.bind(v),
                Arg::MaybeText(v) => q.bind(v),
                Arg::Int(v) => q.bind(v),
                Arg::Flag(v) => q.bind(v),
            };
        }
        q.execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
    }

    /// An organisation, taken away at the end. `columns` and `values` add to `id, name, slug` (values from `$2`).
    pub async fn tenant_with(&self, columns: &str, values: &str, binds: Vec<Arg>) -> Uuid {
        let tenant = Uuid::new_v4();
        self.tenants.lock().unwrap().push(tenant);
        let mut all = vec![Arg::Id(tenant)];
        all.extend(binds);
        self.raw(
            &format!(
                "insert into public.tenants (id, name, slug{columns}) values ($1, 'Admin Forms Test', 'forms-' || $1::text{values})"
            ),
            all,
        )
        .await;
        tenant
    }

    pub async fn tenant(&self) -> Uuid {
        self.tenant_with("", "", vec![]).await
    }

    /// A signed-in person with a live session, in `tenant`, holding `roles`.
    pub async fn person(&self, tenant: Option<Uuid>, roles: &[&str]) -> Person {
        let (account, session) = live_session(&self.admin).await;
        self.users.lock().unwrap().push(account.id);
        self.raw(
            "update public.profiles set tenant_id = $2 where id = $1",
            vec![Arg::Id(account.id), Arg::MaybeId(tenant)],
        )
        .await;
        for role in roles {
            self.raw(
                "insert into public.user_roles (user_id, role) values ($1, $2::app_role)",
                vec![Arg::Id(account.id), Arg::Text(role.to_string())],
            )
            .await;
        }
        Person {
            id: account.id,
            token: sign(&claims(account.id, session), SECRET),
            session,
        }
    }

    /// End a person's session.
    pub async fn sign_out(&self, person: &Person) {
        sqlx::query("delete from auth.sessions where id = $1")
            .bind(person.session)
            .execute(&self.admin)
            .await
            .unwrap();
    }

    /// Take away everything the test put in the development database: every row of its organisations, in every
    /// table that has one, and its people.
    pub async fn done(self) {
        let (tenants, users) = self.created();
        Self::remove(&self.admin, &tenants, &users).await;
    }

    /// The organisations and people put in so far.
    pub fn created(&self) -> (Vec<Uuid>, Vec<Uuid>) {
        (self.tenants.lock().unwrap().clone(), self.users.lock().unwrap().clone())
    }

    /// Take away these organisations, every row of them in every table that has one, and these people.
    pub async fn remove(admin: &PgPool, tenants: &[Uuid], users: &[Uuid]) {
        let tables: Vec<(String,)> = sqlx::query_as(
            "select c.table_name::text from information_schema.columns c \
               join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name \
              where c.table_schema = 'public' and c.column_name = 'tenant_id' and t.table_type = 'BASE TABLE' \
              order by 1",
        )
        .fetch_all(admin)
        .await
        .unwrap();
        let mut tx = admin.begin().await.unwrap();
        sqlx::query("set local session_replication_role = replica")
            .execute(&mut *tx)
            .await
            .unwrap();
        for (table,) in tables {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "delete from public.\"{table}\" where tenant_id = any($1)"
            )))
            .bind(tenants)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        sqlx::query("delete from public.tenants where id = any($1)")
            .bind(tenants)
            .execute(&mut *tx)
            .await
            .unwrap();
        for sql in [
            "delete from public.user_roles where user_id = any($1)",
            "delete from public.profiles where id = any($1)",
            "delete from auth.sessions where user_id = any($1)",
            "delete from auth.users where id = any($1)",
        ] {
            sqlx::query(sqlx::AssertSqlSafe(sql))
                .bind(users)
                .execute(&mut *tx)
                .await
                .unwrap();
        }
        tx.commit().await.unwrap();
    }
}
