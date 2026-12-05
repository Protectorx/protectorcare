//! Bounce and complaint events from Amazon SES via SNS, against the development database and a stand-in for SNS.
//! The signing keys are made when the tests run; none is stored.

mod common;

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
const CERT_URL: &str = "https://sns.ap-southeast-2.amazonaws.com/SimpleNotificationService-test.pem";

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
fn certificate_pem(key: &PrivateKey) -> String {
    let public = key.to_public_key().to_public_key_der().unwrap();
    let empty = der(0x30, &[]);
    let mut to_be_signed = der(0xa0, &der(0x02, &[2]));
    to_be_signed.extend(der(0x02, &[1]));
    for _ in 0..4 {
        to_be_signed.extend(&empty);
    }
    to_be_signed.extend(public.as_bytes());
    let mut certificate = der(0x30, &to_be_signed);
    certificate.extend(&empty);
    certificate.extend(der(0x03, &[0]));
    let body = base64::engine::general_purpose::STANDARD.encode(der(0x30, &certificate));
    format!("-----BEGIN CERTIFICATE-----\n{body}\n-----END CERTIFICATE-----\n")
}

#[derive(Default)]
struct Sns {
    certificate_fetches: AtomicUsize,
    confirmations: Mutex<Vec<String>>,
}

async fn sns_stub(sns: Arc<Sns>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let (for_cert, for_confirm) = (sns.clone(), sns);
    let router = axum::Router::new()
        .route(
            "/SimpleNotificationService-test.pem",
            axum::routing::get(move || {
                let sns = for_cert.clone();
                async move {
                    sns.certificate_fetches.fetch_add(1, Ordering::Relaxed);
                    certificate_pem(&keys().0)
                }
            }),
        )
        .route(
            "/broken.pem",
            axum::routing::get(|| async { (StatusCode::INTERNAL_SERVER_ERROR, "no") }),
        )
        .route("/not-a-certificate.pem", axum::routing::get(|| async { "hello" }))
        .route(
            "/",
            axum::routing::get(move |uri: axum::http::Uri| {
                let sns = for_confirm.clone();
                async move {
                    sns.confirmations
                        .lock()
                        .unwrap()
                        .push(uri.query().unwrap_or_default().to_string());
                    "<ConfirmSubscriptionResponse/>"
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
        "Timestamp": "2026-12-06T00:00:00.000Z",
        "SignatureVersion": "2",
        "SigningCertURL": CERT_URL,
    });
    sign(&mut m, &keys().0);
    m
}

fn bounce(recipients: &[&str]) -> Value {
    json!({
        "eventType": "Bounce",
        "mail": { "messageId": format!("ses-{}", Uuid::new_v4()) },
        "bounce": {
            "bounceType": "Permanent",
            "bounceSubType": "General",
            "feedbackId": "feedback-1",
            "bouncedRecipients": recipients.iter().map(|r| json!({ "emailAddress": r })).collect::<Vec<_>>(),
        },
    })
}

async fn post_raw(state: &AppState, body: String) -> (StatusCode, String) {
    let request = Request::builder()
        .method("POST")
        .uri("/functions/v1/ses-sns-events")
        .header("content-type", "text/plain; charset=UTF-8")
        .body(Body::from(body))
        .unwrap();
    let response = app(state.clone()).oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, String::from_utf8_lossy(&bytes).into_owned())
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

async fn feedback_rows(admin: &PgPool, email: &str) -> Vec<String> {
    sqlx::query_as::<_, (String,)>(
        "select status from public.email_send_log where recipient_email = $1 and status in ('bounced', 'complained') order by created_at",
    )
    .bind(email)
    .fetch_all(admin)
    .await
    .unwrap()
    .into_iter()
    .map(|(s,)| s)
    .collect()
}

#[tokio::test]
async fn a_permanent_bounce_suppresses_its_recipients_and_handling_it_twice_changes_nothing() {
    let w = world().await;
    let (one, two) = (address(), address());
    let message = notification(&bounce(&[&one.to_uppercase(), &two]));

    assert_eq!(
        post(&w.state, &message).await,
        (StatusCode::OK, "suppressed".to_string())
    );
    for email in [&one, &two] {
        let (reason, metadata) = suppressed(&w.admin, email).await.expect("suppressed, lower-cased");
        assert_eq!(reason, "bounce");
        assert_eq!(
            (&metadata["source"], &metadata["bounce_type"]),
            (&json!("ses-sns"), &json!("Permanent"))
        );
        assert_eq!(metadata["sns_message_id"], message["MessageId"]);
        assert_eq!(feedback_rows(&w.admin, email).await, ["bounced"]);
    }
    // SNS delivers at least once: the same message again is accepted and adds nothing
    assert_eq!(post(&w.state, &message).await.0, StatusCode::OK);
    assert_eq!(feedback_rows(&w.admin, &one).await, ["bounced"]);
    // the certificate was fetched once and kept
    assert_eq!(w.sns.certificate_fetches.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn a_complaint_suppresses_and_an_address_that_only_unsubscribed_is_marked_with_the_stronger_reason() {
    let w = world().await;
    let (complainer, unsubscribed) = (address(), address());
    sqlx::query("insert into public.suppressed_emails (email, reason) values ($1, 'unsubscribe')")
        .bind(&unsubscribed)
        .execute(&w.admin)
        .await
        .unwrap();
    let complaint = json!({
        "notificationType": "Complaint",
        "mail": { "messageId": format!("ses-{}", Uuid::new_v4()) },
        "complaint": { "complaintFeedbackType": "abuse", "complainedRecipients": [{ "emailAddress": complainer }] },
    });
    assert_eq!(post(&w.state, &notification(&complaint)).await.0, StatusCode::OK);
    assert_eq!(suppressed(&w.admin, &complainer).await.unwrap().0, "complaint");
    assert_eq!(feedback_rows(&w.admin, &complainer).await, ["complained"]);

    // account emails ignore a plain unsubscribe; they must not ignore a bounce
    assert_eq!(
        post(&w.state, &notification(&bounce(&[&unsubscribed]))).await.0,
        StatusCode::OK
    );
    assert_eq!(suppressed(&w.admin, &unsubscribed).await.unwrap().0, "bounce");

    // the older signature scheme (SHA-1) is still what some topics use
    let old_scheme = address();
    let mut message = notification(&bounce(&[&old_scheme]));
    message["SignatureVersion"] = json!("1");
    sign(&mut message, &keys().0);
    assert_eq!(post(&w.state, &message).await.0, StatusCode::OK);
    assert!(suppressed(&w.admin, &old_scheme).await.is_some());
}

#[tokio::test]
async fn events_that_are_not_a_permanent_bounce_or_a_complaint_suppress_nobody() {
    let w = world().await;
    let to = address();
    let mut transient = bounce(&[&to]);
    transient["bounce"]["bounceType"] = json!("Transient");
    let events = [
        transient,
        json!({ "eventType": "Delivery", "mail": { "messageId": "x" }, "delivery": { "recipients": [to] } }),
        json!({ "eventType": "Open", "mail": { "messageId": "x" } }),
        // a permanent bounce naming nobody, or nothing that is one plain address
        bounce(&[]),
        bounce(&[
            "",
            "not an address",
            "a@example.test, b@example.test",
            "<script>@example.test",
        ]),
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
    let (odd,): (i64,) = sqlx::query_as(
        "select count(*) from public.suppressed_emails where email like '%script%' or email like '%, %' or email = 'not an address'",
    )
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(odd, 0);

    // one usable address among unusable ones is still acted on, and a very long list is cut
    let good = address();
    assert_eq!(
        post(&w.state, &notification(&bounce(&["nope", &good]))).await.0,
        StatusCode::OK
    );
    assert!(suppressed(&w.admin, &good).await.is_some());
    let many: Vec<String> = (0..80).map(|_| address()).collect();
    let refs: Vec<&str> = many.iter().map(String::as_str).collect();
    assert_eq!(post(&w.state, &notification(&bounce(&refs))).await.0, StatusCode::OK);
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
    let genuine = notification(&bounce(&[&to]));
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
    let other_victim = address();
    let cases: Vec<(&str, StatusCode, Value)> = vec![
        // the event swapped after signing
        (
            "a changed message",
            StatusCode::FORBIDDEN,
            with(&|m| m["Message"] = json!(bounce(&[&other_victim]).to_string())),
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
        // a certificate from anywhere but Amazon's SNS
        (
            "a certificate from elsewhere",
            StatusCode::FORBIDDEN,
            with(&|m| m["SigningCertURL"] = json!("https://evil.example.test/cert.pem")),
        ),
        (
            "a certificate from a lookalike host",
            StatusCode::FORBIDDEN,
            with(&|m| {
                m["SigningCertURL"] = json!("https://sns.ap-southeast-2.amazonaws.com.evil.example.test/cert.pem")
            }),
        ),
        (
            "a certificate over plain http",
            StatusCode::FORBIDDEN,
            with(&|m| {
                m["SigningCertURL"] =
                    json!("http://sns.ap-southeast-2.amazonaws.com/SimpleNotificationService-test.pem")
            }),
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

    // a certificate that cannot be fetched or read: refused, as an error for SNS to retry
    for path in ["broken.pem", "not-a-certificate.pem", "missing.pem"] {
        let message =
            with(&|m| m["SigningCertURL"] = json!(format!("https://sns.ap-southeast-2.amazonaws.com/{path}")));
        assert_eq!(
            post(&w.state, &message).await.0,
            StatusCode::INTERNAL_SERVER_ERROR,
            "{path}"
        );
    }
    assert!(suppressed(&w.admin, &to).await.is_none());
    assert!(suppressed(&w.admin, &other_victim).await.is_none());
    // and the genuine one still works after all that
    assert_eq!(post(&w.state, &genuine).await.0, StatusCode::OK);
    assert!(suppressed(&w.admin, &to).await.is_some());
}

#[tokio::test]
async fn with_no_topic_configured_everything_is_refused() {
    let mut config = common::config();
    config.ses_sns_topic_arn = None;
    let state = common::state_with(config, 2).await;
    let admin = admin().await;
    let to = address();
    let (status, body) = post(&state, &notification(&bounce(&[&to]))).await;
    assert_eq!(
        (status, body.as_str()),
        (StatusCode::SERVICE_UNAVAILABLE, "not configured")
    );
    assert!(suppressed(&admin, &to).await.is_none());
}

#[tokio::test]
async fn a_subscription_is_confirmed_only_at_amazons_own_address() {
    let w = world().await;
    let confirmation = |subscribe_url: &str, key: &PrivateKey| {
        let mut m = json!({
            "Type": "SubscriptionConfirmation",
            "MessageId": Uuid::new_v4().to_string(),
            "TopicArn": TOPIC,
            "Message": "You have chosen to subscribe to the topic",
            "Timestamp": "2026-12-06T00:00:00.000Z",
            "SignatureVersion": "2",
            "SigningCertURL": CERT_URL,
            "SubscribeURL": subscribe_url,
            "Token": "token-123",
        });
        sign(&mut m, key);
        m
    };
    let genuine = confirmation(
        "https://sns.ap-southeast-2.amazonaws.com/?Action=ConfirmSubscription&TopicArn=x&Token=token-123",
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

    // Even properly signed, an address that is not Amazon's is never visited (the service must not be made to
    // fetch addresses of someone's choosing).
    for elsewhere in [
        "https://evil.example.test/?Action=ConfirmSubscription",
        "http://sns.ap-southeast-2.amazonaws.com/?Action=ConfirmSubscription",
        "https://sns.ap-southeast-2.amazonaws.com.evil.example.test/",
        "http://169.254.169.254/latest/meta-data/",
    ] {
        let (status, _) = post(&w.state, &confirmation(elsewhere, &keys().0)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{elsewhere}");
    }
    // the address changed after signing, or signed by someone else: refused before anything is visited
    let mut swapped = genuine.clone();
    swapped["SubscribeURL"] = json!("https://sns.ap-southeast-2.amazonaws.com/?Action=ConfirmSubscription&Token=other");
    assert_eq!(post(&w.state, &swapped).await.0, StatusCode::FORBIDDEN);
    let forged = confirmation(
        "https://sns.ap-southeast-2.amazonaws.com/?Action=ConfirmSubscription",
        &keys().1,
    );
    assert_eq!(post(&w.state, &forged).await.0, StatusCode::FORBIDDEN);
    assert_eq!(w.sns.confirmations.lock().unwrap().len(), 1);

    // being unsubscribed is acknowledged and nothing else
    let mut unsubscribed = genuine.clone();
    unsubscribed["Type"] = json!("UnsubscribeConfirmation");
    sign(&mut unsubscribed, &keys().0);
    assert_eq!(post(&w.state, &unsubscribed).await, (StatusCode::OK, "ok".to_string()));
    assert_eq!(w.sns.confirmations.lock().unwrap().len(), 1);
}
