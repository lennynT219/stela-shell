use super::*;
use std::ffi::OsString;
use std::fs;
use std::os::windows::ffi::OsStringExt;
use std::path::{Path, PathBuf};

struct Fixture(PathBuf);
impl Fixture {
    fn new(label: &str) -> Self {
        let path = std::env::temp_dir().join(format!("stela-rules-{}-{label}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn open(profile: &Path, scope: &str) -> Rules {
    let canonical = fs::canonicalize(profile).unwrap();
    let canonical = canonical.to_str().unwrap().strip_prefix("\\\\?\\").unwrap();
    Rules::open(canonical, scope, true).unwrap().unwrap()
}

#[test]
fn rule_publication_uses_the_exact_name_across_profile_lengths() {
    let fixture = Fixture::new("rename");
    let scope = "1".repeat(64);
    let id = "a".repeat(64);
    // Exercise every alignment for the UTF-16 name in the native rename buffer.
    let failures: Vec<_> = (1..=8)
        .filter(|n| {
            let profile = fixture.0.join("p".repeat(*n));
            fs::create_dir(&profile).unwrap();
            let rules = open(&profile, &scope);
            let bytes = b"synthetic rule";
            let result = rules.add(&id, bytes);
            let dir = profile.join("ss-write-rules").join(&scope);
            let exact = dir.join(format!("{id}.json"));
            let failed = result.is_err()
                || fs::read_dir(&dir).unwrap().count() != 1
                || !fs::read(&exact).is_ok_and(|saved| saved == bytes)
                || rules.bytes(&id).unwrap() != bytes;
            if !failed {
                rules.remove(&id, bytes).unwrap();
                assert_eq!(fs::read_dir(dir).unwrap().count(), 0);
            }
            failed
        })
        .collect();
    assert!(
        failures.is_empty(),
        "wrong rule name at profile variants {failures:?}"
    );
}

#[test]
fn malformed_legacy_names_never_grant_access_or_break_valid_rules() {
    let fixture = Fixture::new("legacy");
    let scope = "2".repeat(64);
    let old_id = "b".repeat(64);
    let rules = open(&fixture.0, &scope);
    let dir = fixture.0.join("ss-write-rules").join(&scope);
    let mut invalid: Vec<_> = format!("{old_id}.json").encode_utf16().collect();
    invalid.push(0xd800); // NTFS names can contain an unpaired UTF-16 code unit.
    let old = dir.join(OsString::from_wide(&invalid));
    let bytes = b"synthetic legacy record";
    fs::write(&old, bytes).unwrap();
    assert!(rules.bytes(&old_id).unwrap().is_empty());
    assert!(rules.ids().unwrap().is_empty());
    rules.add(&old_id, bytes).unwrap();
    assert_eq!(rules.ids().unwrap(), vec![old_id.as_bytes().to_vec()]);
    assert_eq!(rules.bytes(&old_id).unwrap(), bytes);
    rules.remove(&old_id, bytes).unwrap();
    assert!(rules.ids().unwrap().is_empty());
    assert_eq!(fs::read(&old).unwrap(), bytes);
}
