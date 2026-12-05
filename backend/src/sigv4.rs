//! AWS Signature Version 4 for one JSON POST. Only what the email dispatcher needs: no query string, and a path
//! made of plain characters.

use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256};

pub(crate) struct Credentials<'a> {
    pub access_key_id: &'a str,
    pub secret_access_key: &'a str,
    pub region: &'a str,
    pub service: &'a str,
}

fn hmac(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes a key of any length");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

/// The `Authorization` header value for a request with exactly these signed headers. `headers` are
/// `(lower-case name, value)` pairs and must include `host` and `x-amz-date`; `amz_date` is `YYYYMMDDTHHMMSSZ`.
pub(crate) fn authorization(
    credentials: &Credentials<'_>,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &[u8],
    amz_date: &str,
) -> String {
    let mut headers: Vec<(&str, String)> = headers
        .iter()
        .map(|(name, value)| (*name, value.split_whitespace().collect::<Vec<_>>().join(" ")))
        .collect();
    headers.sort();
    let canonical_headers: String = headers.iter().map(|(n, v)| format!("{n}:{v}\n")).collect();
    let signed_headers = headers.iter().map(|(n, _)| *n).collect::<Vec<_>>().join(";");
    let canonical_request = format!(
        "{method}\n{path}\n\n{canonical_headers}\n{signed_headers}\n{}",
        hex::encode(Sha256::digest(body))
    );
    let date = &amz_date[..8];
    let scope = format!("{date}/{}/{}/aws4_request", credentials.region, credentials.service);
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
        hex::encode(Sha256::digest(canonical_request.as_bytes()))
    );
    let mut key = hmac(
        format!("AWS4{}", credentials.secret_access_key).as_bytes(),
        date.as_bytes(),
    );
    for part in [credentials.region, credentials.service, "aws4_request"] {
        key = hmac(&key, part.as_bytes());
    }
    let signature = hex::encode(hmac(&key, string_to_sign.as_bytes()));
    format!(
        "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed_headers}, Signature={signature}",
        credentials.access_key_id
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXAMPLE: Credentials<'static> = Credentials {
        access_key_id: "AKIDEXAMPLE",
        secret_access_key: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
        region: "us-east-1",
        service: "service",
    };

    /// The "get-vanilla" and "post-vanilla" cases of AWS's published Signature Version 4 test suite.
    #[test]
    fn matches_the_published_test_vectors() {
        let headers = [("host", "example.amazonaws.com"), ("x-amz-date", "20150830T123600Z")];
        assert_eq!(
            authorization(&EXAMPLE, "GET", "/", &headers, b"", "20150830T123600Z"),
            "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, \
             SignedHeaders=host;x-amz-date, \
             Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31"
        );
        assert_eq!(
            authorization(&EXAMPLE, "POST", "/", &headers, b"", "20150830T123600Z"),
            "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, \
             SignedHeaders=host;x-amz-date, \
             Signature=5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b"
        );
    }

    #[test]
    fn the_signature_covers_the_body_the_headers_and_the_secret() {
        let headers = [("host", "example.amazonaws.com"), ("x-amz-date", "20150830T123600Z")];
        let base = authorization(
            &EXAMPLE,
            "POST",
            "/v2/email/outbound-emails",
            &headers,
            b"{}",
            "20150830T123600Z",
        );
        let other_body = authorization(
            &EXAMPLE,
            "POST",
            "/v2/email/outbound-emails",
            &headers,
            b"{ }",
            "20150830T123600Z",
        );
        let other_host = [("host", "other.amazonaws.com"), ("x-amz-date", "20150830T123600Z")];
        let other_headers = authorization(
            &EXAMPLE,
            "POST",
            "/v2/email/outbound-emails",
            &other_host,
            b"{}",
            "20150830T123600Z",
        );
        let other_secret = Credentials {
            secret_access_key: "another",
            ..EXAMPLE
        };
        let other_key = authorization(
            &other_secret,
            "POST",
            "/v2/email/outbound-emails",
            &headers,
            b"{}",
            "20150830T123600Z",
        );
        assert!(base != other_body && base != other_headers && base != other_key);
        // header order does not matter: they are sorted before signing
        let reordered = [("x-amz-date", "20150830T123600Z"), ("host", "example.amazonaws.com")];
        assert_eq!(
            base,
            authorization(
                &EXAMPLE,
                "POST",
                "/v2/email/outbound-emails",
                &reordered,
                b"{}",
                "20150830T123600Z"
            )
        );
    }
}
