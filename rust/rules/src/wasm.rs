//! The way in from JavaScript: it writes the text into INPUT, then says how much of it there is.
#![allow(unsafe_code)]

use core::cell::UnsafeCell;

const SIZE: usize = 32 * 1024;

struct Input(UnsafeCell<[u16; SIZE]>);
// SAFETY: this module has one thread, and JavaScript does not write while a call runs.
unsafe impl Sync for Input {}
static INPUT: Input = Input(UnsafeCell::new([0; SIZE]));

fn input() -> &'static [u16] {
    // SAFETY: INPUT is always initialised, and nothing in Rust writes to it.
    unsafe { &*INPUT.0.get() }
}

// Asking for more than fits stops the module, and rules.ts takes that as a no.
#[unsafe(no_mangle)]
extern "C" fn input_at() -> *const u16 {
    INPUT.0.get().cast()
}
#[unsafe(no_mangle)]
extern "C" fn input_size() -> usize {
    SIZE
}
#[unsafe(no_mangle)]
extern "C" fn forbidden(len: usize) -> bool {
    crate::forbidden(&input()[..len])
}
#[unsafe(no_mangle)]
extern "C" fn open_site(len: usize) -> bool {
    crate::open_site(&input()[..len])
}
#[unsafe(no_mangle)]
extern "C" fn is_public(len: usize) -> bool {
    crate::is_public(&input()[..len])
}
#[unsafe(no_mangle)]
extern "C" fn known(want: usize, have: usize) -> bool {
    let (first, rest) = input().split_at(want);
    crate::known(first, &rest[..have])
}

#[panic_handler]
fn stop(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}
