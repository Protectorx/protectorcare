//! Bounce and complaint events from Amazon SES via SNS, against the development database and a stand-in for SNS.
//! The signing keys are made when the tests run; none is stored.

use crate::common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use base64::Engine;
use common::admin;
use http_body_util::BodyExt;
use protectorcare_api::{AppState, app};
use rsa::pkcs8::EncodePublicKey;
use rsa::signature::{SignatureEncoding, Signer};
use rsa::{Generate, PrivateKey};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tower::ServiceExt;
use uuid::Uuid;

const TOPIC: &str = "arn:aws:sns:ap-southeast-2:123456789012:ses-feedback";
const SNS: &str = "https://sns.ap-southeast-2.amazonaws.com";
const CERT_PATH: &str = "/SimpleNotificationService-0a1b2c3d4e5f.pem";
/// The secret in the address SNS is subscribed with.
const KEY: &str = "k-0123456789abcdef0123456789abcdef";
/// Long ago: an event this old about a message we have no record of is not waited for.
const OLD: &str = "2020-01-01T00:00:00.000Z";

fn cert_url() -> String {
    format!("{SNS}{CERT_PATH}")
}

/// The key the stand-in's certificate carries, and one it does not.
fn keys() -> &'static (PrivateKey, PrivateKey) {
    static KEYS: OnceLock<(PrivateKey, PrivateKey)> = OnceLock::new();
    KEYS.get_or_init(|| (PrivateKey::generate(), PrivateKey::generate()))
}

fn der(tag: u8, content: &[u8]) -> Vec<u8> {
    let mut out = vec![tag];
    match content.len() {
        n if n < 0x80 => out.push(n as u8),
        n if n < 0x100 => out.extend([0x81, n as u8]),
        n => out.extend([0x82, (n >> 8) as u8, n as u8]),
    }
    out.extend(content);
    out
}

/// A certificate in the X.509 layout around a public key. Its other fields are empty: only the key is read.
fn certificate_pem(public_key: &[u8]) -> String {
    let empty = der(0x30, &[]);
    let mut to_be_signed = der(0xa0, &der(0x02, &[2]));
    to_be_signed.extend(der(0x02, &[1]));
    for _ in 0..4 {
        to_be_signed.extend(&empty);
    }
    to_be_signed.extend(public_key);
    let mut certificate = der(0x30, &to_be_signed);
    certificate.extend(&empty);
    certificate.extend(der(0x03, &[0]));
    let body = base64::engine::general_purpose::STANDARD.encode(der(0x30, &certificate));
    format!("-----BEGIN CERTIFICATE-----\n{body}\n-----END CERTIFICATE-----\n")
}

#[derive(Default)]
struct Sns {
    certificate_fetches: AtomicUsize,
    other_fetches: AtomicUsize,
    confirmations: Mutex<Vec<String>>,
    /// What a subscription confirmation is answered with (200 when unset).
    confirmation_status: Mutex<Option<u16>>,
}

async fn sns_stub(sns: Arc<Sns>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let (for_cert, for_other, for_confirm) = (sns.clone(), sns.clone(), sns);
    let router = axum::Router::new()
        .route(
            CERT_PATH,
            axum::routing::get(move || {
                let sns = for_cert.clone();
                async move {
                    sns.certificate_fetches.fetch_add(1, Ordering::Relaxed);
                    certificate_pem(keys().0.to_public_key().to_public_key_der().unwrap().as_bytes())
                }
            }),
        )
        .route(
            "/{other}",
            axum::routing::get(move |axum::extract::Path(other): axum::extract::Path<String>| {
                let sns = for_other.clone();
                async move {
                    sns.other_fetches.fetch_add(1, Ordering::Relaxed);
                    use axum::response::IntoResponse;
                    let answer = match other.as_str() {
                        // an error from the server
                        "SimpleNotificationService-bad1.pem" => (StatusCode::INTERNAL_SERVER_ERROR, String::new()),
                        // not a certificate at all
                        "SimpleNotificationService-bad2.pem" => (StatusCode::OK, "hello".to_string()),
                        // a redirect, which is neither followed nor taken as the certificate
                        "SimpleNotificationService-bad3.pem" => {
                            return (StatusCode::FOUND, [("location", CERT_PATH)], String::new()).into_response();
                        }
                        // a certificate whose key is not an RSA key
                        "SimpleNotificationService-bad4.pem" => (StatusCode::OK, certificate_pem(&der(0x30, &[]))),
                        // far larger than any certificate
                        "SimpleNotificationService-bad5.pem" => (StatusCode::OK, "A".repeat(200_000)),
                        // the same, sent in pieces with no length stated up front
                        "SimpleNotificationService-bad6.pem" => {
                            let pieces = (0..50).map(|_| Ok::<_, std::io::Error>("A".repeat(4000)));
                            return Body::from_stream(futures_util::stream::iter(pieces)).into_response();
                        }
                        _ => (StatusCode::NOT_FOUND, String::new()),
                    };
                    answer.into_response()
                }
            }),
        )
        .route(
            "/",
            axum::routing::get(move |uri: axum::http::Uri| {
                let sns = for_confirm.clone();
                async move {
                    sns.confirmations
                        .lock()
                        .unwrap()
                        .push(uri.query().unwrap_or_default().to_string());
                    let status = sns.confirmation_status.lock().unwrap().unwrap_or(200);
                    (StatusCode::from_u16(status).unwrap(), "<ConfirmSubscriptionResponse/>")
                }
            }),
        );
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    address
}

struct World {
    state: AppState,
    admin: PgPool,
    sns: Arc<Sns>,
}

async fn world() -> World {
    let sns = Arc::new(Sns::default());
    let mut config = common::config();
    config.ses_sns_topic_arn = Some(TOPIC.into());
    config.ses_sns_url_key = Some(KEY.into());
    config.sns_endpoint = Some(sns_stub(sns.clone()).await);
    World {
        state: common::state_with(config, 4).await,
        admin: admin().await,
        sns,
    }
}

fn address() -> String {
    format!("fb-{}@example.test", Uuid::new_v4())
}

/// Our record of having sent a message: SES's id for it, and who it went to. Returns that id.
async fn sent_to(admin: &PgPool, to: &str, tenant: Option<Uuid>) -> String {
    let ses_id = format!("ses-{}", Uuid::new_v4());
    sqlx::query(
        "insert into public.email_send_log (message_id, template_name, recipient_email, status, provider_message_id, \
                                            tenant_id, sender_kind) \
         values ($1, 'test', $2, 'sent', $3, $4, 'platform')",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(to)
    .bind(&ses_id)
    .bind(tenant)
    .execute(admin)
    .await
    .unwrap();
    ses_id
}

/// The string SNS signs, built here independently of the service's own.
fn signed_text(m: &Value) -> String {
    let fields: &[&str] = if m["Type"] == "Notification" {
        &["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"]
    } else {
        &[
            "Message",
            "MessageId",
            "SubscribeURL",
            "Timestamp",
            "Token",
            "TopicArn",
            "Type",
        ]
    };
    let mut out = String::new();
    for field in fields {
        if let Some(value) = m[*field].as_str() {
            out.push_str(&format!("{field}\n{value}\n"));
        }
    }
    out
}

fn sign(m: &mut Value, key: &PrivateKey) {
    let text = signed_text(m);
    let signature = if m["SignatureVersion"] == "1" {
        rsa::pkcs1v15::SigningKey::<sha1::Sha1>::new(key.clone())
            .sign(text.as_bytes())
            .to_vec()
    } else {
        rsa::pkcs1v15::SigningKey::<sha2::Sha256>::new(key.clone())
            .sign(text.as_bytes())
            .to_vec()
    };
    m["Signature"] = json!(base64::engine::general_purpose::STANDARD.encode(signature));
}

/// A genuine notification carrying an SES event.
fn notification(event: &Value) -> Value {
    let mut m = json!({
        "Type": "Notification",
        "MessageId": Uuid::new_v4().to_string(),
        "TopicArn": TOPIC,
        "Message": event.to_string(),
        "Timestamp": OLD,
        "SignatureVersion": "2",
        "SigningCertURL": cert_url(),
    });
    sign(&mut m, &keys().0);
    m
}

/// A permanent bounce of the message SES knows as `ses_id`, naming these recipients.
fn bounce(ses_id: &str, recipients: &[&str]) -> Value {
    json!({
        "eventType": "Bounce",
        "mail": { "messageId": ses_id, "tags": { "tenant_id": [Uuid::new_v4().to_string()] } },
        "bounce": {
            "bounceType": "Permanent",
            "bounceSubType": "General",
            "feedbackId": "feedback-1",
            "bouncedRecipients": recipients.iter().map(|r| json!({ "emailAddress": r })).collect::<Vec<_>>(),
        },
    })
}

fn complaint(ses_id: &str, recipient: &str) -> Value {
    json!({
        "notificationType": "Complaint",
        "mail": { "messageId": ses_id },
        "complaint": { "complaintFeedbackType": "abuse", "complainedRecipients": [{ "emailAddress": recipient }] },
    })
}

async fn post_to(state: &AppState, uri: &str, body: String) -> (StatusCode, String) {
    let request = Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "text/plain; charset=UTF-8")
        .body(Body::from(body))
        .unwrap();
    let response = app(state.clone()).oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, String::from_utf8_lossy(&bytes).into_owned())
}

async fn post_raw(state: &AppState, body: String) -> (StatusCode, String) {
    post_to(state, &format!("/functions/v1/ses-sns-events?key={KEY}"), body).await
}

async fn post(state: &AppState, message: &Value) -> (StatusCode, String) {
    post_raw(state, message.to_string()).await
}

async fn suppressed(admin: &PgPool, email: &str) -> Option<(String, Value)> {
    sqlx::query_as("select reason, coalesce(metadata, '{}'::jsonb) from public.suppressed_emails where email = $1")
        .bind(email)
        .fetch_optional(admin)
        .await
        .unwrap()
}

async fn feedback_rows(admin: &PgPool, email: &str) -> Vec<(String, Option<Uuid>)> {
    sqlx::query_as(
        "select status, tenant_id from public.email_send_log \
          where recipient_email = $1 and status in ('bounced', 'complained') order by created_at",
    )
    .bind(email)
    .fetch_all(admin)
    .await
    .unwrap()
}

async fn tenant(admin: &PgPool) -> Uuid {
    let id = Uuid::new_v4();
    let mut tx = admin.begin().await.unwrap();
    // fixture only: the guards on this table are not what is under test
    sqlx::query("set local session_replication_role = replica")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'Acme Care', $2)")
        .bind(id)
        .bind(format!("acme-{}", id.simple()))
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    id
}

#[tokio::test]
async fn a_permanent_bounce_suppresses_who_the_message_went_to_and_handling_it_twice_changes_nothing() {
    let w = world().await;
    let sender = tenant(&w.admin).await;
    let to = address();
    let ses_id = sent_to(&w.admin, &to, Some(sender)).await;
    // SES reports the address in whatever case the mail server used
    let message = notification(&bounce(&ses_id, &[&to.to_uppercase()]));

    assert_eq!(
        post(&w.state, &message).await,
        (StatusCode::OK, "suppressed".to_string())
    );
    let (reason, metadata) = suppressed(&w.admin, &to).await.expect("suppressed, lower-cased");
    assert_eq!(reason, "bounce");
    assert_eq!(
        (
            &metadata["source"],
            &metadata["bounce_type"],
            &metadata["ses_message_id"]
        ),
        (&json!("ses-sns"), &json!("Permanent"), &json!(ses_id))
    );
    assert_eq!(metadata["sns_message_id"], message["MessageId"]);
    // recorded against the tenant that sent it, by our own record, not by the tag the event carries
    assert_eq!(
        feedback_rows(&w.admin, &to).await,
        [("bounced".to_string(), Some(sender))]
    );

    // SNS delivers at least once: the same message again is accepted and adds nothing
    assert_eq!(post(&w.state, &message).await.0, StatusCode::OK);
    assert_eq!(feedback_rows(&w.admin, &to).await.len(), 1);
    // the certificate was fetched once and kept
    assert_eq!(w.sns.certificate_fetches.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn an_event_only_ever_affects_who_our_own_record_says_the_message_went_to() {
    let w = world().await;
    let victim_tenant = tenant(&w.admin).await;
    let (ours, bystander) = (address(), address());
    let ses_id = sent_to(&w.admin, &ours, None).await;

    // Genuinely signed (so: from someone able to publish to the topic, or SES relaying what a hostile mail
    // server claimed), but about a message we never sent, with a tag naming a tenant to pin it on.
    let mut foreign = bounce("ses-never-sent-by-us", &[&bystander]);
    foreign["mail"]["tags"]["tenant_id"] = json!([victim_tenant.to_string()]);
    assert_eq!(
        post(&w.state, &notification(&foreign)).await,
        (StatusCode::OK, "ignored".to_string())
    );
    // no id at all
    let mut anonymous = bounce(&ses_id, &[&bystander]);
    anonymous["mail"].as_object_mut().unwrap().remove("messageId");
    assert_eq!(
        post(&w.state, &notification(&anonymous)).await,
        (StatusCode::OK, "ignored".to_string())
    );
    assert!(suppressed(&w.admin, &bystander).await.is_none());
    assert!(suppressed(&w.admin, &ours).await.is_none());

    // About a message we did send, but naming someone else: a mail server reports the mailbox that finally
    // refused the message (after an alias or a forward), or whatever it likes. The address we sent to is the
    // one that is suppressed; the one named is not touched.
    let mut widened = bounce(&ses_id, &[&bystander]);
    widened["mail"]["tags"]["tenant_id"] = json!([victim_tenant.to_string()]);
    assert_eq!(
        post(&w.state, &notification(&widened)).await,
        (StatusCode::OK, "suppressed".to_string())
    );
    assert!(
        suppressed(&w.admin, &bystander).await.is_none(),
        "the bystander is untouched"
    );
    assert!(feedback_rows(&w.admin, &bystander).await.is_empty());
    assert_eq!(suppressed(&w.admin, &ours).await.unwrap().0, "bounce");
    // and nothing was pinned on the tenant the tags named
    let (pinned,): (i64,) = sqlx::query_as("select count(*) from public.email_send_log where tenant_id = $1")
        .bind(victim_tenant)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(pinned, 0);
    assert_eq!(feedback_rows(&w.admin, &ours).await, [("bounced".to_string(), None)]);
}

#[tokio::test]
async fn a_fresh_event_about_a_message_with_no_record_yet_is_asked_for_again() {
    let w = world().await;
    let to = address();
    // SES can report a bounce within the second, before our record of sending is written
    let ses_id = format!("ses-{}", Uuid::new_v4());
    let mut early = notification(&bounce(&ses_id, &[&to]));
    early["Timestamp"] = json!(chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
    sign(&mut early, &keys().0);
    let (status, _) = post(&w.state, &early).await;
    assert_eq!(
        status,
        StatusCode::SERVICE_UNAVAILABLE,
        "an error, so SNS brings it back"
    );
    assert!(suppressed(&w.admin, &to).await.is_none());

    // the record is written; SNS delivers the same event again
    sqlx::query(
        "insert into public.email_send_log (message_id, template_name, recipient_email, status, provider_message_id) \
         values ($1, 'test', $2, 'sent', $3)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&to)
    .bind(&ses_id)
    .execute(&w.admin)
    .await
    .unwrap();
    assert_eq!(post(&w.state, &early).await, (StatusCode::OK, "suppressed".to_string()));
    assert!(suppressed(&w.admin, &to).await.is_some());
}

#[tokio::test]
async fn without_the_key_in_its_address_the_endpoint_does_not_exist() {
    let w = world().await;
    let to = address();
    let id = sent_to(&w.admin, &to, None).await;
    let genuine = notification(&bounce(&id, &[&to])).to_string();
    for uri in [
        "/functions/v1/ses-sns-events".to_string(),
        "/functions/v1/ses-sns-events?key=".to_string(),
        "/functions/v1/ses-sns-events?key=wrong".to_string(),
        format!("/functions/v1/ses-sns-events?key={}", &KEY[..KEY.len() - 1]),
        format!("/functions/v1/ses-sns-events?key={KEY}x"),
        format!("/functions/v1/ses-sns-events?token={KEY}"),
    ] {
        // even a perfectly genuine message
        assert_eq!(
            post_to(&w.state, &uri, genuine.clone()).await.0,
            StatusCode::NOT_FOUND,
            "{uri}"
        );
    }
    // and nothing was read, fetched or written for any of them
    assert_eq!(
        w.sns.certificate_fetches.load(Ordering::Relaxed) + w.sns.other_fetches.load(Ordering::Relaxed),
        0
    );
    assert!(suppressed(&w.admin, &to).await.is_none());
    assert_eq!(post_raw(&w.state, genuine).await.0, StatusCode::OK);
}

#[tokio::test]
async fn a_reason_on_the_list_is_only_ever_made_stronger() {
    let w = world().await;
    // an address that only unsubscribed: account emails still go to it, so a bounce must re-mark it
    let unsubscribed = address();
    sqlx::query("insert into public.suppressed_emails (email, reason) values ($1, 'unsubscribe')")
        .bind(&unsubscribed)
        .execute(&w.admin)
        .await
        .unwrap();
    let id = sent_to(&w.admin, &unsubscribed, None).await;
    assert_eq!(
        post(&w.state, &notification(&bounce(&id, &[&unsubscribed]))).await.0,
        StatusCode::OK
    );
    assert_eq!(suppressed(&w.admin, &unsubscribed).await.unwrap().0, "bounce");

    // a complaint outranks a bounce, and a later bounce does not take it back
    let to = address();
    let first = sent_to(&w.admin, &to, None).await;
    let second = sent_to(&w.admin, &to, None).await;
    let third = sent_to(&w.admin, &to, None).await;
    assert_eq!(
        post(&w.state, &notification(&bounce(&first, &[&to]))).await.0,
        StatusCode::OK
    );
    assert_eq!(suppressed(&w.admin, &to).await.unwrap().0, "bounce");
    assert_eq!(
        post(&w.state, &notification(&complaint(&second, &to))).await.0,
        StatusCode::OK
    );
    let (reason, metadata) = suppressed(&w.admin, &to).await.unwrap();
    assert_eq!(
        (reason.as_str(), &metadata["complaint_feedback_type"]),
        ("complaint", &json!("abuse"))
    );
    assert_eq!(
        post(&w.state, &notification(&bounce(&third, &[&to]))).await.0,
        StatusCode::OK
    );
    let (reason, metadata) = suppressed(&w.admin, &to).await.unwrap();
    assert_eq!(
        (reason.as_str(), &metadata["complaint_feedback_type"]),
        ("complaint", &json!("abuse"))
    );
    // each event is still on record
    let statuses: Vec<String> = feedback_rows(&w.admin, &to).await.into_iter().map(|(s, _)| s).collect();
    assert_eq!(statuses, ["bounced", "complained", "bounced"]);

    // an unsubscribe followed by a complaint; and the same reason again leaves what is recorded alone
    let quiet = address();
    sqlx::query("insert into public.suppressed_emails (email, reason) values ($1, 'unsubscribe')")
        .bind(&quiet)
        .execute(&w.admin)
        .await
        .unwrap();
    let (one, two) = (
        sent_to(&w.admin, &quiet, None).await,
        sent_to(&w.admin, &quiet, None).await,
    );
    assert_eq!(
        post(&w.state, &notification(&complaint(&one, &quiet))).await.0,
        StatusCode::OK
    );
    let (reason, first) = suppressed(&w.admin, &quiet).await.unwrap();
    assert_eq!(reason, "complaint");
    assert_eq!(
        post(&w.state, &notification(&complaint(&two, &quiet))).await.0,
        StatusCode::OK
    );
    assert_eq!(
        suppressed(&w.admin, &quiet).await.unwrap().1["ses_message_id"],
        first["ses_message_id"]
    );
}

#[tokio::test]
async fn the_older_sha1_signature_scheme_is_refused() {
    let w = world().await;
    let to = address();
    let id = sent_to(&w.admin, &to, None).await;
    // correctly signed with the right key, in the scheme a topic uses until it is set to version 2
    let mut message = notification(&bounce(&id, &[&to]));
    message["SignatureVersion"] = json!("1");
    sign(&mut message, &keys().0);
    assert_eq!(post(&w.state, &message).await.0, StatusCode::FORBIDDEN);
    assert!(suppressed(&w.admin, &to).await.is_none());
}

#[tokio::test]
async fn events_that_are_not_a_permanent_bounce_or_a_complaint_suppress_nobody() {
    let w = world().await;
    let to = address();
    let id = sent_to(&w.admin, &to, None).await;
    let mut transient = bounce(&id, &[&to]);
    transient["bounce"]["bounceType"] = json!("Transient");
    let events = [
        transient,
        json!({ "eventType": "Delivery", "mail": { "messageId": id }, "delivery": { "recipients": [to] } }),
        json!({ "eventType": "Open", "mail": { "messageId": id } }),
        // a permanent bounce naming nobody at all
        bounce(&id, &[]),
        bounce(&id, &[""]),
        json!("not an event"),
    ];
    for event in events {
        assert_eq!(
            post(&w.state, &notification(&event)).await,
            (StatusCode::OK, "ignored".to_string()),
            "{event}"
        );
    }
    assert!(suppressed(&w.admin, &to).await.is_none());

    // what an event carries beyond the addresses is kept short, whatever it is
    let mut bloated = bounce(&id, &[&to]);
    bloated["bounce"]["bounceSubType"] = json!("x".repeat(5000));
    bloated["bounce"]["feedbackId"] = json!({ "nested": vec!["a"; 100] });
    assert_eq!(post(&w.state, &notification(&bloated)).await.0, StatusCode::OK);
    let (_, metadata) = suppressed(&w.admin, &to).await.unwrap();
    assert_eq!(metadata["bounce_sub_type"].as_str().map(str::len), Some(100));
    assert!(metadata["feedback_id"].is_null());

    // a message recorded as sent to very many addresses (ours go to one each): at most fifty are acted on
    let many: Vec<String> = (0..80).map(|_| address()).collect();
    let id = sent_to(&w.admin, &many[0], None).await;
    for other in &many[1..] {
        sqlx::query(
            "insert into public.email_send_log (message_id, template_name, recipient_email, status, provider_message_id) \
             values ($1, 'test', $2, 'sent', $3)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(other)
        .bind(&id)
        .execute(&w.admin)
        .await
        .unwrap();
    }
    let refs: Vec<&str> = many.iter().map(String::as_str).collect();
    assert_eq!(
        post(&w.state, &notification(&bounce(&id, &refs))).await.0,
        StatusCode::OK
    );
    let (listed,): (i64,) = sqlx::query_as("select count(*) from public.suppressed_emails where email = any($1)")
        .bind(&many)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(listed, 50);
}

#[tokio::test]
async fn nothing_is_believed_unless_it_is_proven_to_come_from_the_one_topic() {
    let w = world().await;
    let to = address();
    let id = sent_to(&w.admin, &to, None).await;
    let genuine = notification(&bounce(&id, &[&to]));
    let with = |change: &dyn Fn(&mut Value)| {
        let mut m = genuine.clone();
        change(&mut m);
        m
    };
    let resigned = |change: &dyn Fn(&mut Value), key: &PrivateKey| {
        let mut m = genuine.clone();
        change(&mut m);
        sign(&mut m, key);
        m
    };
    let other = address();
    let other_id = sent_to(&w.admin, &other, None).await;
    let certificate_at = |url: &str| {
        let url = url.to_string();
        // signed by the attacker's own key, as it would be if they controlled what that address serves
        resigned(&move |m: &mut Value| m["SigningCertURL"] = json!(url), &keys().1)
    };
    let cases: Vec<(&str, StatusCode, Value)> = vec![
        // the event swapped after signing
        (
            "a changed message",
            StatusCode::FORBIDDEN,
            with(&|m| m["Message"] = json!(bounce(&other_id, &[&other]).to_string())),
        ),
        (
            "a changed id",
            StatusCode::FORBIDDEN,
            with(&|m| m["MessageId"] = json!("another")),
        ),
        (
            "a subject added",
            StatusCode::FORBIDDEN,
            with(&|m| m["Subject"] = json!("x")),
        ),
        (
            "a signature that is not one",
            StatusCode::FORBIDDEN,
            with(&|m| m["Signature"] = json!("AAAA")),
        ),
        (
            "a signature that is not base64",
            StatusCode::FORBIDDEN,
            with(&|m| m["Signature"] = json!("***")),
        ),
        // signed properly, but not by Amazon's key
        (
            "someone else's key",
            StatusCode::FORBIDDEN,
            resigned(&|_| {}, &keys().1),
        ),
        // signed properly by the right key, for another topic
        (
            "another topic",
            StatusCode::FORBIDDEN,
            resigned(
                &|m| m["TopicArn"] = json!("arn:aws:sns:ap-southeast-2:999999999999:other"),
                &keys().0,
            ),
        ),
        // the scheme named does not match the one used, or is unknown
        (
            "the wrong scheme",
            StatusCode::FORBIDDEN,
            with(&|m| m["SignatureVersion"] = json!("1")),
        ),
        (
            "an unknown scheme",
            StatusCode::FORBIDDEN,
            with(&|m| m["SignatureVersion"] = json!("3")),
        ),
        // A certificate from anywhere but the topic's own SNS host. The first three are a storage bucket named
        // "sns", which anyone could own: its owner signs with their own key and serves the matching certificate.
        (
            "a bucket named sns",
            StatusCode::FORBIDDEN,
            certificate_at(&format!("https://sns.s3.amazonaws.com{CERT_PATH}")),
        ),
        (
            "a bucket named sns, accelerated",
            StatusCode::FORBIDDEN,
            certificate_at(&format!("https://sns.s3-accelerate.amazonaws.com{CERT_PATH}")),
        ),
        (
            "a bucket named sns, by region",
            StatusCode::FORBIDDEN,
            certificate_at(&format!("https://sns.s3-ap-southeast-2.amazonaws.com{CERT_PATH}")),
        ),
        (
            "SNS in another region",
            StatusCode::FORBIDDEN,
            certificate_at(&format!("https://sns.us-east-1.amazonaws.com{CERT_PATH}")),
        ),
        (
            "somewhere else entirely",
            StatusCode::FORBIDDEN,
            certificate_at(&format!("https://evil.example.test{CERT_PATH}")),
        ),
        (
            "a lookalike host",
            StatusCode::FORBIDDEN,
            certificate_at(&format!(
                "https://sns.ap-southeast-2.amazonaws.com.evil.example.test{CERT_PATH}"
            )),
        ),
        (
            "plain http",
            StatusCode::FORBIDDEN,
            certificate_at(&format!("http://sns.ap-southeast-2.amazonaws.com{CERT_PATH}")),
        ),
        (
            "another path on the right host",
            StatusCode::FORBIDDEN,
            certificate_at(&format!("{SNS}/uploads/cert.pem")),
        ),
        (
            "the right path with a query",
            StatusCode::FORBIDDEN,
            certificate_at(&format!("{SNS}{CERT_PATH}?v=2")),
        ),
        (
            "not an SNS message",
            StatusCode::BAD_REQUEST,
            json!({ "Type": "Notification" }),
        ),
        (
            "no type",
            StatusCode::BAD_REQUEST,
            with(&|m| {
                m.as_object_mut().unwrap().remove("Type");
            }),
        ),
        // a type SNS does not sign, however it is signed
        (
            "an unknown type",
            StatusCode::FORBIDDEN,
            resigned(&|m| m["Type"] = json!("Other"), &keys().0),
        ),
    ];
    for (what, status, message) in cases {
        assert_eq!(post(&w.state, &message).await.0, status, "{what}");
    }
    assert_eq!(post_raw(&w.state, "not json".into()).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(post_raw(&w.state, String::new()).await.0, StatusCode::BAD_REQUEST);
    // the same field twice: which one was signed and which one would be acted on is not a question to be asked
    let twice = genuine.to_string().replacen(
        '{',
        &format!("{{\"Message\":{},", json!(bounce(&other_id, &[&other]).to_string())),
        1,
    );
    assert_eq!(post_raw(&w.state, twice).await.0, StatusCode::BAD_REQUEST);
    // none of that fetched anything: every refusal above was made before any address was visited
    assert_eq!(
        w.sns.certificate_fetches.load(Ordering::Relaxed) + w.sns.other_fetches.load(Ordering::Relaxed),
        1
    );

    assert!(suppressed(&w.admin, &to).await.is_none());
    assert!(suppressed(&w.admin, &other).await.is_none());
    // and the genuine one still works after all that
    assert_eq!(post(&w.state, &genuine).await.0, StatusCode::OK);
    assert!(suppressed(&w.admin, &to).await.is_some());
}

#[tokio::test]
async fn a_certificate_that_cannot_be_fetched_or_read_is_refused_and_not_asked_for_again_at_once() {
    let w = world().await;
    let to = address();
    let id = sent_to(&w.admin, &to, None).await;
    let genuine = notification(&bounce(&id, &[&to]));
    for (what, path) in [
        ("a server error", "bad1"),
        ("not a certificate", "bad2"),
        ("a redirect", "bad3"),
        ("a key that is not RSA", "bad4"),
        ("far too large", "bad5"),
        ("far too large, with no length stated", "bad6"),
        ("not there", "0000"),
    ] {
        let mut message = genuine.clone();
        message["SigningCertURL"] = json!(format!("{SNS}/SimpleNotificationService-{path}.pem"));
        sign(&mut message, &keys().0);
        let before = w.sns.other_fetches.load(Ordering::Relaxed);
        // an error, so that SNS tries again later
        assert_eq!(
            post(&w.state, &message).await.0,
            StatusCode::INTERNAL_SERVER_ERROR,
            "{what}"
        );
        assert_eq!(w.sns.other_fetches.load(Ordering::Relaxed), before + 1, "{what}");
        // asked again straight away (as a stranger hammering the endpoint would), it is refused without a fetch
        for _ in 0..3 {
            assert_eq!(
                post(&w.state, &message).await.0,
                StatusCode::INTERNAL_SERVER_ERROR,
                "{what}"
            );
        }
        assert_eq!(
            w.sns.other_fetches.load(Ordering::Relaxed),
            before + 1,
            "{what}: fetched once only"
        );
    }
    assert!(suppressed(&w.admin, &to).await.is_none());
}

#[tokio::test]
async fn with_no_topic_configured_everything_is_refused() {
    let mut config = common::config();
    config.ses_sns_topic_arn = None;
    config.ses_sns_url_key = None;
    let state = common::state_with(config, 2).await;
    let admin = admin().await;
    let to = address();
    let id = sent_to(&admin, &to, None).await;
    let (status, body) = post(&state, &notification(&bounce(&id, &[&to]))).await;
    assert_eq!(
        (status, body.as_str()),
        (StatusCode::SERVICE_UNAVAILABLE, "not configured")
    );
    assert!(suppressed(&admin, &to).await.is_none());
}

#[tokio::test]
async fn a_subscription_is_confirmed_only_at_the_topics_own_sns_host() {
    let w = world().await;
    let confirmation = |subscribe_url: &str, key: &PrivateKey| {
        let mut m = json!({
            "Type": "SubscriptionConfirmation",
            "MessageId": Uuid::new_v4().to_string(),
            "TopicArn": TOPIC,
            "Message": "You have chosen to subscribe to the topic",
            "Timestamp": OLD,
            "SignatureVersion": "2",
            "SigningCertURL": cert_url(),
            "SubscribeURL": subscribe_url,
            "Token": "token-123",
        });
        sign(&mut m, key);
        m
    };
    let genuine = confirmation(
        &format!("{SNS}/?Action=ConfirmSubscription&TopicArn=x&Token=token-123"),
        &keys().0,
    );
    assert_eq!(
        post(&w.state, &genuine).await,
        (StatusCode::OK, "confirmed".to_string())
    );
    assert_eq!(
        *w.sns.confirmations.lock().unwrap(),
        ["Action=ConfirmSubscription&TopicArn=x&Token=token-123"]
    );

    // Even properly signed, an address anywhere else is never visited (the service must not be made to fetch
    // addresses of someone's choosing).
    for elsewhere in [
        "https://evil.example.test/?Action=ConfirmSubscription",
        "http://sns.ap-southeast-2.amazonaws.com/?Action=ConfirmSubscription",
        "https://sns.ap-southeast-2.amazonaws.com.evil.example.test/",
        "https://sns.s3.amazonaws.com/?Action=ConfirmSubscription",
        "https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription",
        "https://sns.ap-southeast-2.amazonaws.com/some/other/path",
        "http://169.254.169.254/latest/meta-data/",
    ] {
        let (status, _) = post(&w.state, &confirmation(elsewhere, &keys().0)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{elsewhere}");
    }
    // the address changed after signing, or signed by someone else: refused before anything is visited
    let mut swapped = genuine.clone();
    swapped["SubscribeURL"] = json!(format!("{SNS}/?Action=ConfirmSubscription&Token=other"));
    assert_eq!(post(&w.state, &swapped).await.0, StatusCode::FORBIDDEN);
    let forged = confirmation(&format!("{SNS}/?Action=ConfirmSubscription"), &keys().1);
    assert_eq!(post(&w.state, &forged).await.0, StatusCode::FORBIDDEN);
    assert_eq!(w.sns.confirmations.lock().unwrap().len(), 1);

    // a redirect, or an error, from SNS is not "confirmed"
    for status in [302, 403, 500] {
        *w.sns.confirmation_status.lock().unwrap() = Some(status);
        let again = confirmation(
            &format!("{SNS}/?Action=ConfirmSubscription&Token=t-{status}"),
            &keys().0,
        );
        assert_eq!(
            post(&w.state, &again).await,
            (StatusCode::BAD_GATEWAY, "confirmation failed".to_string()),
            "{status}"
        );
    }
    *w.sns.confirmation_status.lock().unwrap() = None;

    // being unsubscribed is acknowledged and nothing else
    let before = w.sns.confirmations.lock().unwrap().len();
    let mut unsubscribed = genuine.clone();
    unsubscribed["Type"] = json!("UnsubscribeConfirmation");
    sign(&mut unsubscribed, &keys().0);
    assert_eq!(post(&w.state, &unsubscribed).await, (StatusCode::OK, "ok".to_string()));
    assert_eq!(w.sns.confirmations.lock().unwrap().len(), before);
}
