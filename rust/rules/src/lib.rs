//! The rules no model can talk its way around: commands that never run, addresses that may be opened, and what counts as the
//! public internet. src/rules.ts loads them as WebAssembly. proofs.rs holds what is proved about them.
//!
//! Text comes in as UTF-16, the way JavaScript keeps it.
#![cfg_attr(target_arch = "wasm32", no_std)]
#![deny(unsafe_code)]

use core::net::{Ipv4Addr, Ipv6Addr};

#[cfg(kani)]
mod proofs;
#[cfg(target_arch = "wasm32")]
mod wasm;

const SHELLS: [&str; 6] = ["sh", "bash", "zsh", "dash", "ksh", "fish"];
const RUNNERS: [&str; 6] = [
    "eval",
    "base64",
    "osascript",
    "launchctl",
    "crontab",
    "security",
];
const SECRETS: [&str; 5] = [".ssh", ".aws", ".netrc", ".gnupg", ".env"];
const ANYWHERE: [&str; 5] = [
    ".claude.json",
    ".zshrc",
    "reelbriefs",
    "dangerously",
    "bypasspermissions",
];

const OPEN_SITES: [&str; 12] = [
    "github.com",
    "raw.githubusercontent.com",
    "api.github.com",
    "www.npmjs.com",
    "registry.npmjs.org",
    "pypi.org",
    "crates.io",
    "formulae.brew.sh",
    "code.claude.com",
    "docs.claude.com",
    "platform.claude.com",
    "modelcontextprotocol.io",
];

// Everything that is not the public internet: this Mac, your home network, and ranges that lead back to them.
const INSIDE: [([u8; 4], u32); 10] = [
    ([0, 0, 0, 0], 8),
    ([10, 0, 0, 0], 8),
    ([100, 64, 0, 0], 10),
    ([127, 0, 0, 0], 8),
    ([169, 254, 0, 0], 16),
    ([172, 16, 0, 0], 12),
    ([192, 0, 0, 0], 24),
    ([192, 168, 0, 0], 16),
    ([198, 18, 0, 0], 15),
    ([224, 0, 0, 0], 3),
];

fn is_space(c: u16) -> bool {
    matches!(c, 9..=13 | 0x20 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff)
}

fn is_word(c: Option<&u16>) -> bool {
    c.is_some_and(|&c| matches!(c, 0x30..=0x39 | 0x41..=0x5a | 0x5f | 0x61..=0x7a))
}

/// Whether a word starts or ends right before `at`.
fn edge(text: &[u16], at: usize) -> bool {
    is_word(at.checked_sub(1).and_then(|i| text.get(i))) != is_word(text.get(at))
}

/// Whether `what`, which is lower case, stands at `at` in any case.
fn has(text: &[u16], at: usize, what: &str) -> bool {
    let what = what.as_bytes();
    let mut i = 0;
    while i < what.len() {
        match text.get(at + i) {
            Some(&c) if c == u16::from(what[i]) || c == u16::from(what[i].to_ascii_uppercase()) => {
                i += 1
            }
            _ => return false,
        }
    }
    true
}

fn has_word_end(text: &[u16], at: usize, what: &str) -> bool {
    has(text, at, what) && edge(text, at + what.len())
}

fn is_shell(text: &[u16], at: usize) -> bool {
    SHELLS.iter().any(|s| has_word_end(text, at, s))
}

fn first_word(text: &[u16], after: usize) -> Option<usize> {
    (after..text.len()).find(|&at| !is_space(text[at]))
}

/// Whether the first word from `after` on is a command that `wanted` knows, by its name or its path.
fn runs(text: &[u16], after: usize, wanted: impl Fn(usize) -> bool) -> bool {
    let mut at = after;
    let mut before = true;
    let mut starts = true;
    while let Some(&c) = text.get(at) {
        if !is_space(c) {
            before = false;
            if starts && wanted(at) {
                return true;
            }
            starts = c == u16::from(b'/');
        } else if !before {
            return false;
        }
        at += 1;
    }
    false
}

fn downloads(text: &[u16], after: usize) -> bool {
    first_word(text, after)
        .is_some_and(|at| has_word_end(text, at, "curl") || has_word_end(text, at, "wget"))
}

fn forbidden_at(text: &[u16], at: usize) -> bool {
    ANYWHERE.iter().any(|s| has(text, at, s))
        || SECRETS.iter().any(|s| has_word_end(text, at, s))
        || has(text, at, "|") && runs(text, at + 1, |at| is_shell(text, at))
        || (has(text, at, "$(") || has(text, at, "<(")) && downloads(text, at + 2)
        || has(text, at, "`") && downloads(text, at + 1)
        || edge(text, at)
            && (has_word_end(text, at, "sudo")
                || RUNNERS.iter().any(|s| {
                    has(text, at, s) && text.get(at + s.len()).is_some_and(|&c| is_space(c))
                }))
}

/// Commands that never run, whoever suggested them: downloads piped into a shell, admin rights, hidden code, things that
/// start by themselves, and keys.
pub fn forbidden(text: &[u16]) -> bool {
    (0..text.len()).any(|at| forbidden_at(text, at))
}

/// Sites where nobody but the site itself sees what was asked for.
pub fn open_site(host: &[u16]) -> bool {
    OPEN_SITES
        .iter()
        .any(|s| s.len() == host.len() && s.bytes().zip(host).all(|(b, &c)| c == u16::from(b)))
}

/// Whether `want` is an address the agent was given, or a shorter form of it, which says nothing new.
pub fn known(want: &[u16], have: &[u16]) -> bool {
    have.starts_with(want)
        && have
            .get(want.len())
            .is_none_or(|&c| c == u16::from(b'/') || c == u16::from(b'?'))
}

pub fn public_v4(ip: Ipv4Addr) -> bool {
    !INSIDE
        .iter()
        .any(|&(net, bits)| (ip.to_bits() ^ u32::from_be_bytes(net)) >> (32 - bits) == 0)
}

/// Only 2000::/3 is public at all, and 2002::/16 and 2001::/32 inside it can carry a home address.
pub fn public_v6(ip: Ipv6Addr) -> bool {
    let [a, b, ..] = ip.segments();
    ip.to_bits() >> 125 == 1 && a != 0x2002 && (a, b) != (0x2001, 0)
}

/// Whatever does not read as an address is not public.
pub fn is_public(text: &[u16]) -> bool {
    let mut ascii = [0u8; 45];
    let Some(line) = ascii.get_mut(..text.len()) else {
        return false;
    };
    for (to, &c) in line.iter_mut().zip(text) {
        let Ok(c) = u8::try_from(c) else { return false };
        *to = c;
    }
    let Ok(line) = core::str::from_utf8(line) else {
        return false;
    };
    line.parse().is_ok_and(public_v4) || line.parse().is_ok_and(public_v6)
}
