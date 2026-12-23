//! The worker phone's upload rules: a port of `supabase/functions/_shared/worker-document.ts` (the types of "Other
//! documents", the file types taken and how their bytes must start, where a document is stored, and the plain words
//! for the database's refusals), for `worker-mobile-document-upload` and `worker-mobile-qualification-upload`.
//!
//! The phone (`src/components/mobile/OtherDocumentUpload.tsx`) checks a file with the TypeScript module before it
//! sends it, so the words here are the same, character for character; the tests pin them, and the stored names, to
//! that module's own output.

use uuid::Uuid;

/// What a worker may file from the phone, with the names the phone shows (`public._worker_document_types()`).
/// Screening, police checks and qualifications have their own flows and are not filed here.
pub(crate) const WORKER_DOCUMENT_TYPES: [(&str, &str); 6] = [
    ("drivers_licence", "Driver's licence"),
    ("car_insurance", "Car insurance"),
    ("vehicle_registration", "Vehicle registration"),
    ("visa", "Visa / work rights"),
    ("employment_contract", "Signed contract"),
    ("other", "Other document"),
];

pub(crate) fn is_worker_document_type(kind: &str) -> bool {
    WORKER_DOCUMENT_TYPES.iter().any(|(k, _)| *k == kind)
}

/// The worker's phone uploads have their own private bucket, apart from the paid templates in `compliance-docs`.
pub(crate) const WORKER_DOCUMENT_BUCKET: &str = "worker-documents";
/// The largest file, as both buckets' own limit.
pub(crate) const WORKER_DOCUMENT_MAX_BYTES: usize = 10 * 1024 * 1024;

/// The kinds of file taken. "Other documents" take PDF and the photos the upload scanner can tell by their bytes
/// (`of_declared`, the module's own map). A qualification's certificate also takes the iPhone's own photos, HEIC
/// and HEIF (`of_declared_certificate`), as its bucket does and as the edge function did: they are checked by
/// their bytes here (an HEIF `ftyp` box), though the scanner cannot tell them apart and records them as an error,
/// as it did on Supabase.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    Pdf,
    Jpg,
    Png,
    Heic,
    Heif,
}

/// The brands an HEIF image (ISO/IEC 23008-12) names in its `ftyp` box: HEVC-coded images and sequences, and the
/// format's own generic brands.
const HEIF_BRANDS: [&[u8; 4]; 11] = [
    b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"hevm", b"hevs", b"mif1", b"mif2", b"msf1",
];

/// Whether the bytes start as an HEIF image does: an `ftyp` box first, with an HEIF brand as its major brand or
/// among its compatible ones.
fn starts_as_heif(bytes: &[u8]) -> bool {
    if bytes.len() < 16 || &bytes[4..8] != b"ftyp" {
        return false;
    }
    let size = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    if !(16..=bytes.len()).contains(&size) {
        return false;
    }
    // the major brand, then (after the minor version) the compatible brands
    let major = [bytes[8], bytes[9], bytes[10], bytes[11]];
    let (compatible, _) = bytes[16..size].as_chunks::<4>();
    std::iter::once(&major)
        .chain(compatible)
        .any(|brand| HEIF_BRANDS.contains(&brand))
}

impl Kind {
    /// The declared type this kind is taken under, exactly as the browser writes it (`WORKER_DOCUMENT_MIME`).
    pub(crate) fn of_declared(mimetype: &str) -> Option<Self> {
        match mimetype {
            "application/pdf" => Some(Self::Pdf),
            "image/jpeg" => Some(Self::Jpg),
            "image/png" => Some(Self::Png),
            _ => None,
        }
    }

    /// The declared types a qualification's certificate is taken under (the edge function's `ALLOWED`, and the
    /// `qualification-documents` bucket's): those of "Other documents", and HEIC and HEIF.
    pub(crate) fn of_declared_certificate(mimetype: &str) -> Option<Self> {
        match mimetype {
            "image/heic" => Some(Self::Heic),
            "image/heif" => Some(Self::Heif),
            other => Self::of_declared(other),
        }
    }

    pub(crate) fn mimetype(self) -> &'static str {
        match self {
            Self::Pdf => "application/pdf",
            Self::Jpg => "image/jpeg",
            Self::Png => "image/png",
            Self::Heic => "image/heic",
            Self::Heif => "image/heif",
        }
    }

    /// The extension a stored file of this kind is given (the scanner checks the bytes against it).
    pub(crate) fn extension(self) -> &'static str {
        match self {
            Self::Pdf => "pdf",
            Self::Jpg => "jpg",
            Self::Png => "png",
            Self::Heic => "heic",
            Self::Heif => "heif",
        }
    }

    /// Whether the file's leading bytes are this kind's (`bytesMatch`): a renamed file is refused.
    pub(crate) fn bytes_match(self, bytes: &[u8]) -> bool {
        match self {
            Self::Pdf => bytes.starts_with(&[0x25, 0x50, 0x44, 0x46]),
            Self::Jpg => bytes.starts_with(&[0xff, 0xd8, 0xff]),
            Self::Png => bytes.starts_with(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
            Self::Heic | Self::Heif => starts_as_heif(bytes),
        }
    }
}

pub(crate) const EMPTY: &str = "That file is empty.";
pub(crate) const TOO_LARGE: &str = "File too large — max 10 MB.";
pub(crate) const WRONG_TYPE: &str = "Use a PDF, JPG or PNG. On iPhone, choose “Most Compatible” for photos.";
pub(crate) const NOT_WHAT_IT_SAYS: &str =
    "That file isn't the type its name says — export it again as a PDF, JPG or PNG.";

/// Size and declared type (`checkWorkerDocumentMeta`): what the phone can check before sending.
pub(crate) fn check_meta(size: usize, mimetype: &str) -> Result<Kind, &'static str> {
    if size == 0 {
        return Err(EMPTY);
    }
    if size > WORKER_DOCUMENT_MAX_BYTES {
        return Err(TOO_LARGE);
    }
    Kind::of_declared(mimetype).ok_or(WRONG_TYPE)
}

/// The full check (`checkWorkerDocument`): size, declared type, and the leading bytes.
pub(crate) fn check(mimetype: &str, bytes: &[u8]) -> Result<Kind, &'static str> {
    let kind = check_meta(bytes.len(), mimetype)?;
    if !kind.bytes_match(bytes) {
        return Err(NOT_WHAT_IT_SAYS);
    }
    Ok(kind)
}

/// A file's name made into a plain part of a storage key, as `workerDocumentPath` makes it: its own extension (a
/// dot and up to five letters or digits at the end) dropped, every run of anything but ASCII letters, digits, `_`
/// and `-` made one `_`, `_` taken off both ends, at most 60 characters; `document` if nothing is left.
pub(crate) fn plain_base(name: &str) -> String {
    let stem = match name.rfind('.') {
        Some(dot) => {
            let tail = &name[dot + 1..];
            if (1..=5).contains(&tail.len()) && tail.bytes().all(|b| b.is_ascii_alphanumeric()) {
                &name[..dot]
            } else {
                name
            }
        }
        None => name,
    };
    let mut base = String::with_capacity(stem.len());
    let mut in_run = false;
    for c in stem.chars() {
        if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
            base.push(c);
            in_run = false;
        } else if !in_run {
            base.push('_');
            in_run = true;
        }
    }
    let base: String = base.trim_matches('_').chars().take(60).collect();
    if base.is_empty() { "document".into() } else { base }
}

/// Where a worker's document is stored (`workerDocumentPath`): their own folder, the time it was filed in
/// milliseconds, the name made plain, and the extension of the type its bytes were checked to be.
pub(crate) fn document_path(tenant: Uuid, employee: Uuid, kind: Kind, name: &str, now_ms: i64) -> String {
    format!(
        "{tenant}/{employee}/worker-uploads/{now_ms}-{}.{}",
        plain_base(name),
        kind.extension()
    )
}

/// Plain words for `worker_mobile_add_document`'s refusals (`workerDocumentError`). Only ever given the code of a
/// refusal the function raised; never the database's own words.
pub(crate) fn refusal_words(code: &str) -> &'static str {
    if code.contains("Invalid or expired session") {
        "Your session has ended — sign in again."
    } else if code.contains("invalid_document_type") {
        "Choose what kind of document this is."
    } else if code.contains("invalid_document_name") {
        "Give the document a name (2–120 characters)."
    } else if code.contains("invalid_expiry") {
        "That expiry date doesn't look right."
    } else if code.contains("invalid_issue_date") {
        "That issue date doesn't look right."
    } else if code.contains("invalid_file") {
        "That file can't be filed — use a PDF, JPG or PNG under 10 MB."
    } else if code.contains("file_not_uploaded") || code.contains("file_already_filed") {
        "The upload didn't complete — try again."
    } else {
        "Couldn't file the document — try again."
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TENANT: &str = "11111111-1111-4111-8111-111111111111";
    const EMPLOYEE: &str = "55555555-5555-4555-8555-555555555555";

    #[test]
    fn stored_names_are_the_typescript_module_s_own() {
        // workerDocumentPath(T, E, "pdf", name, 1712345678901), run under node on the module itself
        let (tenant, employee) = (Uuid::parse_str(TENANT).unwrap(), Uuid::parse_str(EMPLOYEE).unwrap());
        for (name, base) in [
            ("Car insurance 2026–27.pdf", "Car_insurance_2026_27"),
            ("IMG_0001.JPG", "IMG_0001"),
            ("scan", "scan"),
            ("..pdf", "document"),
            ("a  b__c.png", "a_b__c"),
            ("  __Police check (final)__ .jpeg", "Police_check_final"),
            ("résumé.tar.gz", "r_sum_tar"),
            (&format!("{}.pdf", "x".repeat(70)), &"x".repeat(60)),
            ("", "document"),
            ("😀😀.png", "document"),
            ("a.b.c.d.e.f", "a_b_c_d_e"),
            ("notes.", "notes"),
            ("file.123456", "file_123456"),
            ("Driver's licence", "Driver_s_licence"),
            ("___", "document"),
            ("a/b\\c.pdf", "a_b_c"),
            ("Visa\u{202E}fdp.png", "Visa_fdp"),
        ] {
            assert_eq!(
                document_path(tenant, employee, Kind::Pdf, name, 1_712_345_678_901),
                format!("{TENANT}/{EMPLOYEE}/worker-uploads/1712345678901-{base}.pdf"),
                "{name:?}"
            );
        }
    }

    #[test]
    fn refusals_are_put_in_the_module_s_words() {
        for (code, words) in [
            ("Invalid or expired session", "Your session has ended — sign in again."),
            ("invalid_document_type", "Choose what kind of document this is."),
            ("invalid_document_name", "Give the document a name (2–120 characters)."),
            ("invalid_expiry", "That expiry date doesn't look right."),
            ("invalid_issue_date", "That issue date doesn't look right."),
            (
                "invalid_file_type",
                "That file can't be filed — use a PDF, JPG or PNG under 10 MB.",
            ),
            (
                "invalid_file_size",
                "That file can't be filed — use a PDF, JPG or PNG under 10 MB.",
            ),
            (
                "invalid_file_path",
                "That file can't be filed — use a PDF, JPG or PNG under 10 MB.",
            ),
            ("file_not_uploaded", "The upload didn't complete — try again."),
            ("file_already_filed", "The upload didn't complete — try again."),
            ("something else", "Couldn't file the document — try again."),
            ("", "Couldn't file the document — try again."),
        ] {
            assert_eq!(refusal_words(code), words, "{code:?}");
        }
    }

    #[test]
    fn size_and_declared_type_are_checked_as_the_phone_checks_them() {
        assert_eq!(check_meta(0, "application/pdf"), Err(EMPTY));
        assert_eq!(check_meta(1, "application/pdf"), Ok(Kind::Pdf));
        assert_eq!(check_meta(WORKER_DOCUMENT_MAX_BYTES, "image/png"), Ok(Kind::Png));
        assert_eq!(check_meta(WORKER_DOCUMENT_MAX_BYTES + 1, "image/png"), Err(TOO_LARGE));
        assert_eq!(check_meta(5, "image/jpeg"), Ok(Kind::Jpg));
        // "Other documents" take no HEIC (their bucket does not); the module's map is exact, so a type written any
        // other way is refused
        for refused in [
            "image/heic",
            "image/heif",
            "image/jpg",
            "IMAGE/JPEG",
            "",
            "image/gif",
            "text/html",
        ] {
            assert_eq!(check_meta(5, refused), Err(WRONG_TYPE), "{refused:?}");
        }
        assert!(is_worker_document_type("drivers_licence"));
        assert!(is_worker_document_type("other"));
        for not_one in ["", "police_check", "Other", "drivers_licence "] {
            assert!(!is_worker_document_type(not_one), "{not_one:?}");
        }
    }

    #[test]
    fn a_file_must_start_as_its_declared_type_does() {
        let pdf = b"%PDF-1.7\n...";
        let jpg = [0xff, 0xd8, 0xff, 0xe0, 0, 0x10];
        let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0];
        assert_eq!(check("application/pdf", pdf), Ok(Kind::Pdf));
        assert_eq!(check("image/jpeg", &jpg), Ok(Kind::Jpg));
        assert_eq!(check("image/png", &png), Ok(Kind::Png));
        assert_eq!(check("image/png", pdf), Err(NOT_WHAT_IT_SAYS));
        assert_eq!(check("application/pdf", &jpg), Err(NOT_WHAT_IT_SAYS));
        assert_eq!(check("image/jpeg", &png), Err(NOT_WHAT_IT_SAYS));
        // too short to hold the signature
        assert_eq!(check("image/png", &png[..7]), Err(NOT_WHAT_IT_SAYS));
        assert_eq!(check("application/pdf", b"%PD"), Err(NOT_WHAT_IT_SAYS));
        assert_eq!(check("application/pdf", b"<html>"), Err(NOT_WHAT_IT_SAYS));
        assert_eq!(check("application/pdf", b""), Err(EMPTY));
    }

    /// An `ftyp` box of `size` bytes with these brands, then a little more of a file.
    fn ftyp(size: u32, major: &[u8; 4], compatible: &[&[u8; 4]]) -> Vec<u8> {
        let mut out = size.to_be_bytes().to_vec();
        out.extend_from_slice(b"ftyp");
        out.extend_from_slice(major);
        out.extend_from_slice(&[0, 0, 0, 0]);
        for brand in compatible {
            out.extend_from_slice(*brand);
        }
        out.extend_from_slice(b"\0\0\0\x08meta");
        out
    }

    #[test]
    fn a_certificate_may_also_be_an_iphone_photo_checked_by_its_bytes() {
        // as an iPhone writes one, and as other phones and converters do
        let iphone = ftyp(24, b"heic", &[b"mif1", b"heic"]);
        let generic = ftyp(28, b"mif1", &[b"mif1", b"miaf", b"heic"]);
        let compatible_only = ftyp(24, b"isom", &[b"isom", b"msf1"]);
        for (declared, kind) in [("image/heic", Kind::Heic), ("image/heif", Kind::Heif)] {
            assert_eq!(Kind::of_declared_certificate(declared), Some(kind));
            assert_eq!(Kind::of_declared(declared), None, "{declared}: not for Other documents");
            assert_eq!(kind.mimetype(), declared);
            for bytes in [&iphone, &generic, &compatible_only] {
                assert!(kind.bytes_match(bytes), "{declared} {bytes:?}");
            }
            for not_heif in [
                b"%PDF-1.7 ftypheic".to_vec(),
                // an ftyp box, but of a video or another image format
                ftyp(24, b"isom", &[b"isom", b"mp41"]),
                ftyp(20, b"avif", &[b"avif"]),
                // a box whose stated size is shorter than a box can be, or longer than the file
                ftyp(12, b"heic", &[]),
                ftyp(4096, b"heic", &[b"heic"]),
                b"\0\0\0\x18ftyphei".to_vec(),
                Vec::new(),
            ] {
                assert!(!kind.bytes_match(&not_heif), "{declared} {not_heif:?}");
            }
        }
        assert_eq!((Kind::Heic.extension(), Kind::Heif.extension()), ("heic", "heif"));
        for (declared, kind) in [
            ("application/pdf", Kind::Pdf),
            ("image/jpeg", Kind::Jpg),
            ("image/png", Kind::Png),
        ] {
            assert_eq!(Kind::of_declared_certificate(declared), Some(kind));
        }
        for refused in ["image/HEIC", "image/heic-sequence", "image/gif", "text/html", ""] {
            assert_eq!(Kind::of_declared_certificate(refused), None, "{refused:?}");
        }
    }
}
