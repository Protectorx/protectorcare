//! The object store: where the bytes of stored files live. Any S3-compatible service (Amazon S3, or MinIO in
//! development), addressed in path style: `<endpoint>/<bucket>/<key>`.
//!
//! Only what file storage needs: put, get and delete one object. Requests are signed (`sigv4`), a put carries the
//! SHA-256 of its body so the store rejects anything that was altered on the way, and keys are made by this
//! service (never from a file's name), from characters that need no escaping.

use crate::AppState;
use crate::sigv4;
use axum::body::Bytes;
use chrono::Utc;
use sha2::{Digest, Sha256};

pub(crate) struct Store<'a> {
    state: &'a AppState,
    endpoint: &'a str,
    bucket: &'a str,
    access_key_id: &'a str,
    secret_access_key: &'a str,
}

#[derive(Debug)]
pub(crate) enum StoreError {
    /// No object under that key.
    Missing,
    /// The store could not be reached, or refused. The text is for the log, never for a caller.
    Failed(String),
}

/// A key is letters, digits, `-` and `/`: what this service builds them from.
fn plain_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 200
        && !key.starts_with('/')
        && !key.contains("//")
        && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'/')
}

impl<'a> Store<'a> {
    /// The configured store, or `None` when file storage is not set up.
    pub(crate) fn of(state: &'a AppState) -> Option<Self> {
        let config = &state.config;
        Some(Self {
            state,
            endpoint: config.s3_endpoint.as_deref()?,
            bucket: config.s3_bucket.as_deref()?,
            access_key_id: config.s3_access_key_id.as_deref()?,
            secret_access_key: config.s3_secret_access_key.as_deref()?,
        })
    }

    fn request(
        &self,
        method: reqwest::Method,
        key: &str,
        body: Bytes,
        content_type: Option<&str>,
    ) -> Result<reqwest::RequestBuilder, StoreError> {
        if !plain_key(key) {
            return Err(StoreError::Failed("not a key this service makes".into()));
        }
        let url = reqwest::Url::parse(&format!("{}/{}/{key}", self.endpoint, self.bucket))
            .map_err(|_| StoreError::Failed("the store's address is not a URL".into()))?;
        let host = match (url.host_str(), url.port()) {
            (Some(host), Some(port)) => format!("{host}:{port}"),
            (Some(host), None) => host.to_string(),
            _ => return Err(StoreError::Failed("the store's address has no host".into())),
        };
        let amz_date = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let body_hash = hex::encode(Sha256::digest(&body));
        let mut signed = vec![
            ("host", host.as_str()),
            ("x-amz-content-sha256", body_hash.as_str()),
            ("x-amz-date", amz_date.as_str()),
        ];
        if let Some(content_type) = content_type {
            signed.push(("content-type", content_type));
        }
        let authorization = sigv4::authorization(
            &sigv4::Credentials {
                access_key_id: self.access_key_id,
                secret_access_key: self.secret_access_key,
                region: &self.state.config.s3_region,
                service: "s3",
            },
            method.as_str(),
            url.path(),
            &signed,
            &body,
            &amz_date,
        );
        let mut request = self
            .state
            .outbound
            .request(method, url)
            .header("x-amz-content-sha256", &body_hash)
            .header("x-amz-date", &amz_date)
            .header("authorization", authorization)
            // a file can take longer than the client's usual limit
            .timeout(std::time::Duration::from_secs(120));
        if let Some(content_type) = content_type {
            request = request.header("content-type", content_type);
        }
        Ok(request.body(body))
    }

    fn failed(e: reqwest::Error) -> StoreError {
        // without the address: only the kind of failure
        StoreError::Failed(e.without_url().to_string())
    }

    /// Store `body` under `key`.
    pub(crate) async fn put(&self, key: &str, body: Bytes) -> Result<(), StoreError> {
        // the stored type is always this: what a file is served as is decided by this service, not by the store
        let response = self
            .request(reqwest::Method::PUT, key, body, Some("application/octet-stream"))?
            .send()
            .await
            .map_err(Self::failed)?;
        if response.status().is_success() {
            Ok(())
        } else {
            Err(StoreError::Failed(format!(
                "put answered {}",
                response.status().as_u16()
            )))
        }
    }

    /// The object under `key`, as a response whose body can be streamed on.
    pub(crate) async fn get(&self, key: &str) -> Result<reqwest::Response, StoreError> {
        let response = self
            .request(reqwest::Method::GET, key, Bytes::new(), None)?
            // the answer is streamed on to a caller, who may be on a slow line
            .timeout(std::time::Duration::from_secs(900))
            .send()
            .await
            .map_err(Self::failed)?;
        match response.status().as_u16() {
            200 => Ok(response),
            404 => Err(StoreError::Missing),
            status => Err(StoreError::Failed(format!("get answered {status}"))),
        }
    }

    /// Remove the object under `key`. Removing one that is not there is not an error.
    pub(crate) async fn delete(&self, key: &str) -> Result<(), StoreError> {
        let response = self
            .request(reqwest::Method::DELETE, key, Bytes::new(), None)?
            .send()
            .await
            .map_err(Self::failed)?;
        match response.status().as_u16() {
            200 | 204 | 404 => Ok(()),
            status => Err(StoreError::Failed(format!("delete answered {status}"))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_keys_this_service_makes_are_sent_to_the_store() {
        for good in ["files/0b9f4c1e-6f0e-4c53-9d3a-0f6f3a2f6c11", "a/b", "abc"] {
            assert!(plain_key(good), "{good}");
        }
        for bad in [
            "",
            "/a",
            "a//b",
            "a/../b",
            "a b",
            "a?x=1",
            "a#b",
            "a%2fb",
            "é",
            "a\\b",
            &"a".repeat(201),
        ] {
            assert!(!plain_key(bad), "{bad:?}");
        }
    }
}
