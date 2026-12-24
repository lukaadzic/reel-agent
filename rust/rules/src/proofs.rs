//! What is proved about the rules, by Kani: `cargo kani` in this folder. Kani tries every input at once, not samples. The two
//! about IP addresses cover every address there is. The ones about text cover every text up to the length they name.
//!
//! `forbidden` asks `forbidden_at` about every position, and that looks back one character at most. So the proofs about
//! commands put the command at position 1, behind any one character, and hold wherever it stands in a longer text.

use super::*;

/// The first part of a text, of any length.
fn any_start(all: &[u16]) -> &[u16] {
    let len: usize = kani::any();
    kani::assume(len <= all.len());
    &all[..len]
}

/// Puts `what` at `at`, in any mix of upper and lower case.
fn put(all: &mut [u16], at: usize, what: &str) {
    for (i, b) in what.bytes().enumerate() {
        let upper: bool = kani::any();
        all[at + i] = u16::from(if upper { b.to_ascii_uppercase() } else { b });
    }
}

#[kani::proof]
#[kani::unwind(18)]
fn no_text_breaks_the_rules() {
    let all: [u16; 8] = kani::any();
    let refused = forbidden_at(any_start(&all), 1);
    kani::cover!(refused, "some text is refused");
    kani::cover!(!refused, "some text is not");
}

#[kani::proof]
#[kani::unwind(18)]
fn sudo_is_refused() {
    let mut all: [u16; 7] = kani::any();
    put(&mut all, 1, "sudo");
    kani::assume(!is_word(Some(&all[0])) && !is_word(Some(&all[5])));
    assert!(forbidden_at(&all, 1));
    assert!(forbidden_at(&all[..5], 1));
    assert!(forbidden_at(&all[1..], 0));
}

/// The first word is found behind any spaces and any path, up to 20 characters of both. What counts as a shell is left open
/// here, and the proofs below say that each shell counts.
#[kani::proof]
#[kani::unwind(23)]
fn the_command_after_a_pipe_is_found() {
    let all: [u16; 21] = kani::any();
    let (path, at): (usize, usize) = (kani::any(), kani::any());
    kani::assume(path <= at && at < all.len());
    for (i, &c) in all.iter().enumerate() {
        kani::assume(i >= path || is_space(c));
        kani::assume(i < path || i > at || !is_space(c));
    }
    kani::assume(path == at || all[at - 1] == u16::from(b'/'));
    assert!(runs(&all, 0, |i| i == at));
}

/// A shell's name, as the last word or with more behind it.
fn shell(what: &str) {
    let mut all: [u16; 6] = kani::any();
    put(&mut all, 0, what);
    assert!(is_shell(&all[..what.len()], 0));
    kani::assume(!is_word(Some(&all[what.len()])));
    assert!(is_shell(&all, 0));
}

#[kani::proof]
#[kani::unwind(18)]
fn whatever_pipes_into_a_shell_is_refused() {
    let mut all: [u16; 8] = kani::any();
    all[0] = u16::from(b'|');
    if runs(&all, 1, |at| is_shell(&all, at)) {
        assert!(forbidden_at(&all, 0));
    }
}

/// Behind up to 20 spaces of any kind.
#[kani::proof]
#[kani::unwind(23)]
fn the_first_word_is_found() {
    let all: [u16; 21] = kani::any();
    let at: usize = kani::any();
    kani::assume(at < all.len() && !is_space(all[at]));
    for (i, &c) in all.iter().enumerate() {
        kani::assume(i >= at || is_space(c));
    }
    assert!(first_word(&all, 0) == Some(at));
}

/// A download handed to a shell with $( or <( or a backtick.
fn download(opener: &str) {
    for what in ["curl", "wget"] {
        let mut all: [u16; 8] = kani::any();
        let at = 1 + opener.len();
        put(&mut all, 1, opener);
        put(&mut all, at, what);
        assert!(forbidden_at(&all[..at + 4], 1));
        kani::assume(!is_word(Some(&all[at + 4])));
        assert!(forbidden_at(&all[..at + 5], 1));
    }
}

/// Hidden code, things that start by themselves and the keychain: the command, then a space of any kind.
fn runner(what: &str) {
    let mut all: [u16; 11] = kani::any();
    put(&mut all, 1, what);
    let all = &all[..2 + what.len()];
    kani::assume(!is_word(Some(&all[0])) && is_space(all[1 + what.len()]));
    assert!(forbidden_at(all, 1));
    assert!(forbidden_at(&all[1..], 0));
}

/// A key file or setting, at the end or followed by whatever does not make it a longer word.
fn secret(what: &str) {
    let mut all: [u16; 9] = kani::any();
    put(&mut all, 1, what);
    assert!(forbidden_at(&all[..1 + what.len()], 1));
    kani::assume(!is_word(Some(&all[1 + what.len()])));
    assert!(forbidden_at(&all, 1));
}

fn anywhere(what: &str) {
    let mut all: [u16; 19] = kani::any();
    put(&mut all, 1, what);
    assert!(forbidden_at(&all, 1));
}

macro_rules! refused {
    ($($name:ident: $how:ident $what:expr;)*) => {$(
        #[kani::proof]
        #[kani::unwind(18)]
        fn $name() {
            $how($what);
        }
    )*};
}
refused! {
    sh_is_a_shell: shell SHELLS[0];
    bash_is_a_shell: shell SHELLS[1];
    zsh_is_a_shell: shell SHELLS[2];
    dash_is_a_shell: shell SHELLS[3];
    ksh_is_a_shell: shell SHELLS[4];
    fish_is_a_shell: shell SHELLS[5];
    running_a_download_is_refused: download "$(";
    reading_a_download_is_refused: download "<(";
    a_download_in_backticks_is_refused: download "`";
    eval_is_refused: runner RUNNERS[0];
    base64_is_refused: runner RUNNERS[1];
    osascript_is_refused: runner RUNNERS[2];
    launchctl_is_refused: runner RUNNERS[3];
    crontab_is_refused: runner RUNNERS[4];
    the_keychain_is_refused: runner RUNNERS[5];
    ssh_keys_are_refused: secret SECRETS[0];
    aws_keys_are_refused: secret SECRETS[1];
    netrc_is_refused: secret SECRETS[2];
    gnupg_is_refused: secret SECRETS[3];
    env_files_are_refused: secret SECRETS[4];
    claude_json_is_refused: anywhere ANYWHERE[0];
    zshrc_is_refused: anywhere ANYWHERE[1];
    the_agents_own_folder_is_refused: anywhere ANYWHERE[2];
    dangerous_flags_are_refused: anywhere ANYWHERE[3];
    bypassing_permissions_is_refused: anywhere ANYWHERE[4];
}

/// An address that gets through is the start of one the agent already had, so nothing about you fits in it.
#[kani::proof]
#[kani::unwind(50)]
fn a_known_address_carries_nothing_new() {
    let (want, have): ([u16; 24], [u16; 24]) = kani::any();
    let (want, have) = (any_start(&want), any_start(&have));
    let through = known(want, have);
    kani::cover!(through && !want.is_empty(), "a known address gets through");
    if through {
        assert!(want.len() <= have.len());
        // It ends where a part of the address ends, so https://tool.de is not a shorter https://tool.dev.
        assert!(want.len() == have.len() || matches!(have[want.len()], 0x2f | 0x3f));
        let i: usize = kani::any();
        kani::assume(i < want.len());
        assert!(want[i] == have[i]);
    }
}

#[kani::proof]
#[kani::unwind(27)]
fn an_open_site_is_on_the_list_to_the_letter() {
    let all: [u16; 26] = kani::any();
    let host = any_start(&all);
    let open = open_site(host);
    kani::cover!(open, "a site on the list is open");
    if open {
        // Written out again on purpose: a site added to the rules by accident fails here.
        let listed: [&[u8]; 12] = [
            b"github.com",
            b"raw.githubusercontent.com",
            b"api.github.com",
            b"www.npmjs.com",
            b"registry.npmjs.org",
            b"pypi.org",
            b"crates.io",
            b"formulae.brew.sh",
            b"code.claude.com",
            b"docs.claude.com",
            b"platform.claude.com",
            b"modelcontextprotocol.io",
        ];
        assert!(listed.iter().any(|s| {
            s.len() == host.len() && (0..s.len()).all(|i| host[i] == u16::from(s[i]))
        }));
    }
}

#[kani::proof]
#[kani::unwind(12)]
fn no_home_address_is_public_v4() {
    let ip = Ipv4Addr::from_bits(kani::any());
    let [a, b, c, _] = ip.octets();
    let home = ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_multicast()
        || ip.is_broadcast();
    let shared = a == 0
        || a == 100 && b & 0xc0 == 64
        || a == 192 && b == 0 && c == 0
        || a == 198 && b & 0xfe == 18
        || a >= 224;
    assert!(public_v4(ip) == !(home || shared));
}

#[kani::proof]
fn no_home_address_is_public_v6() {
    let ip = Ipv6Addr::from_bits(kani::any());
    let public = public_v6(ip);
    kani::cover!(public, "some address is public");
    if public {
        assert!(
            !ip.is_loopback()
                && !ip.is_unspecified()
                && !ip.is_unique_local()
                && !ip.is_unicast_link_local()
                && !ip.is_multicast()
        );
        // None of them stands for an IPv4 address: not mapped, not 6to4, not Teredo.
        let [a, b, ..] = ip.segments();
        assert!(ip.to_ipv4().is_none() && a != 0x2002 && (a, b) != (0x2001, 0));
    }
}

/// The other proofs lean on these two, so they are checked against Rust's own idea of them, for every character.
#[kani::proof]
fn spaces_and_words_are_what_javascript_says() {
    let c: u16 = kani::any();
    let char = char::from_u32(u32::from(c));
    let space = c == 0xfeff || c != 0x85 && char.is_some_and(char::is_whitespace);
    assert!(is_space(c) == space);
    assert!(is_word(Some(&c)) == (c == 0x5f || char.is_some_and(|c| c.is_ascii_alphanumeric())));
    assert!(!is_word(None));
}
