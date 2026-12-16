//! One-shot, handle-anchored storage for the file-tool location gate.
//! No messaging state, profile ACL changes, or model/terminal I/O.
use crate::framing::{fields, number, output, read, text, Result};
use crate::security::{check, process_sid, validate, wide, Descriptor, Handle};
use crate::state::{directory_names, final_path, info, profile_handles, relative_optional, Lock};
use std::io::{self, Read};
use std::mem::{offset_of, size_of};
use std::ptr::{copy_nonoverlapping, null_mut};
use windows_sys::Wdk::Storage::FileSystem::{FILE_CREATE, FILE_OPEN, FILE_OPEN_IF};
use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::Security::Cryptography::{
    BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
};
use windows_sys::Win32::Storage::FileSystem::*;

const LIMIT: usize = 4096;
const SCAN_LIMIT: &str = "Too many Windows permission records";

fn key(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

struct Rules {
    _ancestors: Vec<Handle>,
    _base: Handle,
    directory: Handle,
    sid: String,
    descriptor: Descriptor,
}

impl Rules {
    fn open(profile: &str, scope: &str, create: bool) -> Result<Option<Self>> {
        let (_process, sid) = process_sid(std::process::id())?;
        let (ancestors, _) = profile_handles(profile, &sid)?;
        let parent = ancestors.last().unwrap().0;
        let actual = final_path(parent)?;
        let actual = actual
            .strip_prefix("\\\\?\\")
            .ok_or("Invalid profile drive")?;
        // A case-sensitive directory can contain two differently cased names.
        if actual.get(2..) != profile.get(2..)
            || !actual
                .get(..2)
                .zip(profile.get(..2))
                .is_some_and(|(a, b)| a.eq_ignore_ascii_case(b))
        {
            return Err("Profile changed before rule access".into());
        }
        let descriptor = Descriptor::new(&sid)?;
        let private_child = |parent, name, create| -> Result<Option<Handle>> {
            let opened = relative_optional(
                parent,
                name,
                true,
                if create { FILE_OPEN_IF } else { FILE_OPEN },
                create.then_some(&descriptor),
                false,
            )?;
            if let Some(child) = &opened {
                info(child.0, true)?;
                validate(child.0, &sid, true)?;
            }
            Ok(opened)
        };
        let Some(base) = private_child(parent, "ss-write-rules", create)? else {
            return Ok(None);
        };
        let Some(directory) = private_child(base.0, scope, create)? else {
            return Ok(None);
        };
        Ok(Some(Self {
            _ancestors: ancestors,
            _base: base,
            directory,
            sid,
            descriptor,
        }))
    }

    fn file(&self, id: &str, writing: bool) -> Result<Option<Handle>> {
        let file = relative_optional(
            self.directory.0,
            &format!("{id}.json"),
            false,
            FILE_OPEN,
            None,
            writing,
        )?;
        if let Some(handle) = &file {
            info(handle.0, false)?;
            validate(handle.0, &self.sid, true)?;
        }
        Ok(file)
    }

    fn bytes(&self, id: &str) -> Result<Vec<u8>> {
        let Some(file) = self.file(id, false)? else {
            return Ok(vec![]);
        };
        let _lock = Lock::new(file.0, false)?;
        read_record(file.0)
    }

    fn ids(&self) -> Result<Vec<Vec<u8>>> {
        Ok(directory_names(self.directory.0, SCAN_LIMIT)?
            .into_iter()
            .filter_map(|name| {
                // Previous builds could leave malformed filenames. Never repair,
                // interpret or authorize them; only exact record names are readable.
                let id = name.to_str()?.strip_suffix(".json")?;
                key(id).then(|| id.as_bytes().to_vec())
            })
            .collect())
    }

    fn add(&self, id: &str, bytes: &[u8]) -> Result<()> {
        let before = self.bytes(id)?;
        if before == bytes {
            return Ok(());
        }
        if !before.is_empty() {
            return Err("Rule record conflict".into());
        }
        if directory_names(self.directory.0, SCAN_LIMIT)?.len() >= 128 {
            return Err(SCAN_LIMIT.into());
        }
        let mut nonce = [0u8; 16];
        if unsafe {
            BCryptGenRandom(
                null_mut(),
                nonce.as_mut_ptr(),
                nonce.len() as u32,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        } < 0
        {
            return Err("Could not prepare rule record".into());
        }
        let temp = format!(
            ".new-{}",
            nonce.iter().map(|b| format!("{b:02x}")).collect::<String>()
        );
        let file = relative_optional(
            self.directory.0,
            &temp,
            false,
            FILE_CREATE,
            Some(&self.descriptor),
            true,
        )?
        .ok_or("Could not prepare rule record")?;
        // Only after complete bytes and a protected DACL are checked does the final name
        // appear. Rename cannot overwrite a concurrent writer's record.
        let publication = (|| {
            info(file.0, false)?;
            validate(file.0, &self.sid, true)?;
            let mut n = 0;
            unsafe {
                check(WriteFile(
                    file.0,
                    bytes.as_ptr(),
                    bytes.len() as u32,
                    &mut n,
                    null_mut(),
                ))?;
                if n as usize != bytes.len() {
                    return Err("Incomplete rule record".into());
                }
                check(FlushFileBuffers(file.0))?;
            }
            if read_record(file.0)? != bytes {
                return Err("Rule record verification failed".into());
            }
            rename_new(
                file.0,
                &format!("{}\\{id}.json", final_path(self.directory.0)?),
            )
        })();
        if publication.is_err() {
            let _ = delete(file.0);
        } // remove only our unpublished temporary handle
        publication?;
        drop(file);
        if self.bytes(id)? != bytes {
            return Err("Published rule could not be confirmed".into());
        }
        Ok(())
    }

    fn remove(&self, id: &str, expected: &[u8]) -> Result<()> {
        {
            let file = self.file(id, true)?.ok_or("Rule no longer exists")?;
            let _lock = Lock::new(file.0, true)?;
            if read_record(file.0)? != expected {
                return Err("Rule changed before revocation".into());
            }
            delete(file.0)?;
        }
        if self.file(id, false)?.is_some() {
            return Err("Rule revocation could not be confirmed".into());
        }
        Ok(())
    }
}

fn read_record(file: HANDLE) -> Result<Vec<u8>> {
    let mut bytes = vec![0u8; LIMIT + 1];
    let mut n = 0;
    unsafe {
        check(SetFilePointerEx(file, 0, null_mut(), FILE_BEGIN))?;
        check(ReadFile(
            file,
            bytes.as_mut_ptr(),
            bytes.len() as u32,
            &mut n,
            null_mut(),
        ))?;
    }
    if n == 0 || n as usize > LIMIT {
        return Err("Invalid rule record size".into());
    }
    bytes.truncate(n as usize);
    Ok(bytes)
}

fn delete(file: HANDLE) -> Result<()> {
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: 1 };
    unsafe {
        check(SetFileInformationByHandle(
            file,
            FileDispositionInfo,
            (&disposition as *const FILE_DISPOSITION_INFO).cast(),
            size_of::<FILE_DISPOSITION_INFO>() as u32,
        ))
    }
}

fn rename_new(file: HANDLE, destination: &str) -> Result<()> {
    let name = wide(destination)?;
    let byte_length = (name.len() - 1) * size_of::<u16>();
    // FileNameLength excludes the terminator. The Win32 buffer must include it:
    // without it, Windows can publish a name with trailing garbage.
    let size = (offset_of!(FILE_RENAME_INFO, FileName) + name.len() * size_of::<u16>())
        .max(size_of::<FILE_RENAME_INFO>());
    let mut storage = vec![0usize; size.div_ceil(size_of::<usize>())];
    let rename = storage.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    unsafe {
        // Zeroed ReplaceIfExists and RootDirectory: an absolute, handle-derived destination.
        (*rename).FileNameLength = byte_length as u32;
        let filename = rename
            .cast::<u8>()
            .add(offset_of!(FILE_RENAME_INFO, FileName))
            .cast::<u16>();
        copy_nonoverlapping(name.as_ptr(), filename, name.len());
        check(SetFileInformationByHandle(
            file,
            FileRenameInfo,
            rename.cast(),
            size as u32,
        ))
    }
}

pub(crate) fn run() -> Result<()> {
    let mut input = io::stdin().lock();
    let request = read(&mut input)?.ok_or("Missing rule request")?;
    if number(&request[1..5])? != 1 || input.read(&mut [0]).map_err(|_| "Rule input error")? != 0 {
        return Err("Expected a single rule request".into());
    }
    let args = fields(&request[5..])?;
    let [profile, scope, tail @ ..] = args.as_slice() else {
        return Err("Invalid rule request".into());
    };
    let profile = text(profile)?;
    let scope = text(scope)?;
    if profile.len() > 16384 || !key(scope) {
        return Err("Invalid rule scope".into());
    }
    let ids = |items: &[&[u8]]| -> Result<Vec<String>> {
        items
            .iter()
            .map(|raw| {
                let name = text(raw)?;
                if !key(name) {
                    return Err("Invalid rule key".into());
                }
                Ok(name.to_string())
            })
            .collect()
    };
    let result = match (request[0], tail) {
        (1, items) if (1..=16).contains(&items.len()) => {
            let keys = ids(items)?;
            let store = Rules::open(profile, scope, false)?;
            keys.iter()
                .map(|id| store.as_ref().map_or(Ok(vec![]), |s| s.bytes(id)))
                .collect::<Result<Vec<_>>>()?
        }
        (2, []) => Rules::open(profile, scope, false)?.map_or(Ok(vec![]), |s| s.ids())?,
        (op @ (3 | 4), [raw_id, bytes]) if (1..=LIMIT).contains(&bytes.len()) => {
            let id = text(raw_id)?;
            if !key(id) {
                return Err("Invalid rule key".into());
            }
            let rules =
                Rules::open(profile, scope, op == 3)?.ok_or("Rule scope no longer exists")?;
            if op == 3 {
                rules.add(id, bytes)?;
            } else {
                rules.remove(id, bytes)?;
            }
            vec![]
        }
        _ => return Err("Invalid rule operation".into()),
    };
    output(0, 1, &result.iter().map(Vec::as_slice).collect::<Vec<_>>())
}

#[cfg(test)]
mod tests;
