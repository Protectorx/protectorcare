//! Amazon SNS message verification, and reading the SES feedback an SNS notification carries.
//!
//! Ported from `supabase/functions/_shared/sns.ts`. A message is trusted only when its signature verifies against
//! a certificate fetched over HTTPS from an `sns.<region>.amazonaws.com` address: the canonical string is built
//! from the documented fields in their documented order, and the signature is RSA PKCS#1 v1.5 over SHA-1
//! (`SignatureVersion` 1) or SHA-256 (`SignatureVersion` 2).

use base64::Engine;
use rsa::pkcs8::DecodePublicKey;
use rsa::signature::Verifier;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(crate) struct SnsMessage {
    pub r#type: Option<String>,
    pub message_id: Option<String>,
    pub topic_arn: Option<String>,
    pub message: Option<String>,
    pub timestamp: Option<String>,
    pub signature_version: Option<String>,
    pub signature: Option<String>,
    #[serde(rename = "SigningCertURL")]
    pub signing_cert_url: Option<String>,
    pub subject: Option<String>,
    #[serde(rename = "SubscribeURL")]
    pub subscribe_url: Option<String>,
    pub token: Option<String>,
}

/// An `https://sns.<region>.amazonaws.com[.cn]` address with no credentials and the standard port.
fn sns_address(raw: &str) -> Option<reqwest::Url> {
    let url = reqwest::Url::parse(raw).ok()?;
    let host = url.host_str()?;
    let region = host.strip_prefix("sns.").and_then(|rest| {
        rest.strip_suffix(".amazonaws.com.cn")
            .or_else(|| rest.strip_suffix(".amazonaws.com"))
    })?;
    let ok = url.scheme() == "https"
        && !region.is_empty()
        && region
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(url.port(), None | Some(443));
    ok.then_some(url)
}

/// Where a signing certificate may be fetched from.
pub(crate) fn certificate_address(raw: &str) -> Option<reqwest::Url> {
    sns_address(raw).filter(|url| url.path().ends_with(".pem"))
}

/// Where a subscription may be confirmed.
pub(crate) fn subscribe_address(raw: &str) -> Option<reqwest::Url> {
    sns_address(raw)
}

/// The string SNS signs for this message, or `None` for a type it does not sign or a message missing a field.
pub(crate) fn string_to_sign(m: &SnsMessage) -> Option<String> {
    let fields: &[(&str, &Option<String>, bool)] = match m.r#type.as_deref()? {
        "Notification" => &[
            ("Message", &m.message, true),
            ("MessageId", &m.message_id, true),
            ("Subject", &m.subject, false),
            ("Timestamp", &m.timestamp, true),
            ("TopicArn", &m.topic_arn, true),
            ("Type", &m.r#type, true),
        ],
        "SubscriptionConfirmation" | "UnsubscribeConfirmation" => &[
            ("Message", &m.message, true),
            ("MessageId", &m.message_id, true),
            ("SubscribeURL", &m.subscribe_url, true),
            ("Timestamp", &m.timestamp, true),
            ("Token", &m.token, true),
            ("TopicArn", &m.topic_arn, true),
            ("Type", &m.r#type, true),
        ],
        _ => return None,
    };
    let mut out = String::new();
    for (name, value, required) in fields {
        match value {
            Some(value) => {
                out.push_str(name);
                out.push('\n');
                out.push_str(value);
                out.push('\n');
            }
            None if *required => return None,
            None => {}
        }
    }
    Some(out)
}

/// One DER element at `offset`: its tag, and where its content starts and ends.
fn element(der: &[u8], offset: usize) -> Option<(u8, usize, usize)> {
    let tag = *der.get(offset)?;
    let first = *der.get(offset + 1)?;
    let (length, header) = if first & 0x80 == 0 {
        (usize::from(first), 2)
    } else {
        let count = usize::from(first & 0x7f);
        if count == 0 || count > 4 {
            return None;
        }
        let mut length = 0usize;
        for i in 0..count {
            length = length.checked_mul(256)? + usize::from(*der.get(offset + 2 + i)?);
        }
        (length, 2 + count)
    };
    let start = offset + header;
    let end = start.checked_add(length)?;
    (end <= der.len()).then_some((tag, start, end))
}

/// The public key (`SubjectPublicKeyInfo`, DER) inside an X.509 certificate (DER).
pub(crate) fn public_key_of_certificate(der: &[u8]) -> Option<&[u8]> {
    const SEQUENCE: u8 = 0x30;
    let (tag, certificate, _) = element(der, 0)?;
    if tag != SEQUENCE {
        return None;
    }
    let (tag, to_be_signed, _) = element(der, certificate)?;
    if tag != SEQUENCE {
        return None;
    }
    let mut at = to_be_signed;
    let (mut tag, _, mut end) = element(der, at)?;
    if tag == 0xa0 {
        // the optional version field
        at = end;
        (tag, _, end) = element(der, at)?;
    }
    // serial number, signature algorithm, issuer, validity, subject: the key comes after these five
    for _ in 0..5 {
        at = end;
        (tag, _, end) = element(der, at)?;
    }
    (tag == SEQUENCE).then(|| &der[at..end])
}

/// The DER inside a PEM certificate.
pub(crate) fn certificate_der(pem: &str) -> Option<Vec<u8>> {
    let body = pem.split("-----BEGIN CERTIFICATE-----").nth(1)?;
    let body = body.split("-----END CERTIFICATE-----").next()?;
    let compact: String = body.chars().filter(|c| !c.is_whitespace()).collect();
    base64::engine::general_purpose::STANDARD.decode(compact).ok()
}

/// Whether the message's signature is good under this public key (`SubjectPublicKeyInfo`, DER).
pub(crate) fn signature_is_good(m: &SnsMessage, public_key: &[u8]) -> bool {
    let (Some(signed), Some(signature)) = (string_to_sign(m), m.signature.as_deref()) else {
        return false;
    };
    let Ok(signature) = base64::engine::general_purpose::STANDARD.decode(signature) else {
        return false;
    };
    let Ok(signature) = rsa::pkcs1v15::Signature::try_from(signature.as_slice()) else {
        return false;
    };
    let Ok(key) = rsa::PublicKey::from_public_key_der(public_key) else {
        return false;
    };
    match m.signature_version.as_deref() {
        Some("1") => rsa::pkcs1v15::VerifyingKey::<sha1::Sha1>::new(key)
            .verify(signed.as_bytes(), &signature)
            .is_ok(),
        Some("2") => rsa::pkcs1v15::VerifyingKey::<sha2::Sha256>::new(key)
            .verify(signed.as_bytes(), &signature)
            .is_ok(),
        _ => false,
    }
}

#[derive(Debug, PartialEq)]
pub(crate) enum Kind {
    Bounce,
    Complaint,
    Other,
}

/// What an SES event says, as far as the suppression list is concerned.
#[derive(Debug)]
pub(crate) struct Feedback {
    pub kind: Kind,
    /// Addresses to suppress: the recipients of a permanent bounce, or of a complaint.
    pub suppress: Vec<String>,
    pub ses_message_id: Option<String>,
    /// The `tenant_id` tag the message was sent with, when SES passes tags on.
    pub tenant_tag: Option<String>,
    pub detail: Value,
}

/// Read the SES event inside a notification (SES's own notifications, or event publishing).
pub(crate) fn feedback(message: &str) -> Feedback {
    let event: Value = serde_json::from_str(message).unwrap_or(Value::Null);
    let text = |v: &Value| v.as_str().map(str::to_string);
    let kind = event
        .get("notificationType")
        .or_else(|| event.get("eventType"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    let ses_message_id = text(&event["mail"]["messageId"]);
    let tenant_tag = text(&event["mail"]["tags"]["tenant_id"][0]);
    let recipients = |list: &Value| {
        let mut out: Vec<String> = Vec::new();
        for recipient in list.as_array().into_iter().flatten() {
            let address = recipient["emailAddress"]
                .as_str()
                .unwrap_or_default()
                .trim()
                .to_lowercase();
            if !address.is_empty() && !out.contains(&address) {
                out.push(address);
            }
        }
        out
    };
    match kind {
        "Bounce" => {
            let bounce = &event["bounce"];
            let permanent = bounce["bounceType"] == "Permanent";
            Feedback {
                kind: Kind::Bounce,
                suppress: if permanent {
                    recipients(&bounce["bouncedRecipients"])
                } else {
                    Vec::new()
                },
                ses_message_id,
                tenant_tag,
                detail: json!({
                    "bounce_type": bounce["bounceType"],
                    "bounce_sub_type": bounce["bounceSubType"],
                    "feedback_id": bounce["feedbackId"],
                }),
            }
        }
        "Complaint" => {
            let complaint = &event["complaint"];
            Feedback {
                kind: Kind::Complaint,
                suppress: recipients(&complaint["complainedRecipients"]),
                ses_message_id,
                tenant_tag,
                detail: json!({
                    "complaint_feedback_type": complaint["complaintFeedbackType"],
                    "feedback_id": complaint["feedbackId"],
                }),
            }
        }
        other => Feedback {
            kind: Kind::Other,
            suppress: Vec::new(),
            ses_message_id,
            tenant_tag,
            detail: json!({ "type": other }),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_amazons_own_sns_addresses_are_accepted() {
        for good in [
            "https://sns.ap-southeast-2.amazonaws.com/SimpleNotificationService-abc.pem",
            "https://sns.us-east-1.amazonaws.com:443/x.pem",
            "https://sns.cn-north-1.amazonaws.com.cn/x.pem",
        ] {
            assert!(certificate_address(good).is_some(), "{good}");
        }
        for bad in [
            "http://sns.ap-southeast-2.amazonaws.com/x.pem",
            "https://sns.ap-southeast-2.amazonaws.com.evil.example.test/x.pem",
            "https://evil.example.test/sns.ap-southeast-2.amazonaws.com/x.pem",
            "https://sns.ap-southeast-2.amazonaws.com@evil.example.test/x.pem",
            "https://user:pw@sns.ap-southeast-2.amazonaws.com/x.pem",
            "https://sns.ap-southeast-2.amazonaws.com:8443/x.pem",
            "https://sns..amazonaws.com/x.pem",
            "https://sns.a.b.amazonaws.com/x.pem",
            "https://xsns.ap-southeast-2.amazonaws.com/x.pem",
            "https://s3.ap-southeast-2.amazonaws.com/bucket/x.pem",
            "https://sns.ap-southeast-2.amazonaws.com/x.pem.exe",
            "not a url",
            "",
        ] {
            assert!(certificate_address(bad).is_none(), "{bad}");
        }
        assert!(
            subscribe_address("https://sns.ap-southeast-2.amazonaws.com/?Action=ConfirmSubscription&Token=x").is_some()
        );
        assert!(subscribe_address("https://evil.example.test/?Action=ConfirmSubscription").is_none());
    }

    fn message(kind: &str) -> SnsMessage {
        serde_json::from_value(json!({
            "Type": kind,
            "MessageId": "id-1",
            "TopicArn": "arn:aws:sns:ap-southeast-2:123456789012:ses-feedback",
            "Message": "hello",
            "Timestamp": "2026-12-06T00:00:00.000Z",
            "SignatureVersion": "2",
            "Signature": "AAAA",
            "SigningCertURL": "https://sns.ap-southeast-2.amazonaws.com/x.pem",
            "SubscribeURL": "https://sns.ap-southeast-2.amazonaws.com/?Action=ConfirmSubscription",
            "Token": "tok",
        }))
        .unwrap()
    }

    #[test]
    fn the_signed_string_is_the_documented_fields_in_the_documented_order() {
        let mut m = message("Notification");
        assert_eq!(
            string_to_sign(&m).unwrap(),
            "Message\nhello\nMessageId\nid-1\nTimestamp\n2026-12-06T00:00:00.000Z\nTopicArn\n\
             arn:aws:sns:ap-southeast-2:123456789012:ses-feedback\nType\nNotification\n"
        );
        m.subject = Some("A subject".into());
        assert!(
            string_to_sign(&m)
                .unwrap()
                .contains("MessageId\nid-1\nSubject\nA subject\nTimestamp\n")
        );
        // a subscription confirmation signs its address and token too, so neither can be swapped
        assert_eq!(
            string_to_sign(&message("SubscriptionConfirmation")).unwrap(),
            "Message\nhello\nMessageId\nid-1\nSubscribeURL\n\
             https://sns.ap-southeast-2.amazonaws.com/?Action=ConfirmSubscription\nTimestamp\n\
             2026-12-06T00:00:00.000Z\nToken\ntok\nTopicArn\n\
             arn:aws:sns:ap-southeast-2:123456789012:ses-feedback\nType\nSubscriptionConfirmation\n"
        );
        assert!(string_to_sign(&message("SomethingElse")).is_none());
        let mut missing = message("Notification");
        missing.timestamp = None;
        assert!(string_to_sign(&missing).is_none());
    }

    #[test]
    fn reads_bounces_and_complaints() {
        let bounce = feedback(
            &json!({
                "notificationType": "Bounce",
                "mail": { "messageId": "ses-1", "tags": { "tenant_id": ["t-1"] } },
                "bounce": {
                    "bounceType": "Permanent",
                    "bounceSubType": "General",
                    "feedbackId": "f-1",
                    "bouncedRecipients": [
                        { "emailAddress": " Gone@Example.Test " },
                        { "emailAddress": "gone@example.test" },
                        { "emailAddress": "" },
                        {},
                    ],
                },
            })
            .to_string(),
        );
        assert_eq!(bounce.kind, Kind::Bounce);
        assert_eq!(bounce.suppress, ["gone@example.test"]);
        assert_eq!(
            (bounce.ses_message_id.as_deref(), bounce.tenant_tag.as_deref()),
            (Some("ses-1"), Some("t-1"))
        );
        assert_eq!(bounce.detail["bounce_type"], "Permanent");

        // a mailbox that is only full today is not suppressed
        let transient = feedback(
            &json!({ "eventType": "Bounce", "bounce": { "bounceType": "Transient", "bouncedRecipients": [{ "emailAddress": "a@example.test" }] } })
                .to_string(),
        );
        assert_eq!((transient.kind, transient.suppress.len()), (Kind::Bounce, 0));

        let complaint = feedback(
            &json!({ "eventType": "Complaint", "complaint": { "complainedRecipients": [{ "emailAddress": "A@Example.Test" }] } })
                .to_string(),
        );
        assert_eq!(
            (complaint.kind, complaint.suppress),
            (Kind::Complaint, vec!["a@example.test".to_string()])
        );

        for other in [
            json!({ "eventType": "Delivery" }).to_string(),
            "not json".to_string(),
            "[]".to_string(),
        ] {
            let f = feedback(&other);
            assert_eq!((f.kind, f.suppress.len()), (Kind::Other, 0), "{other}");
        }
    }
}
