//! Global allocator for the WebAssembly builds.
//!
//! The default wasm allocator grows linear memory by roughly the size of each
//! request. A flop tree allocates over a gigabyte in small per-node pieces,
//! which turned into tens of thousands of `memory.grow` calls: about 17 s of
//! setup before the first iteration. Here dlmalloc gets its memory in steps
//! of at least 64 MB (or the request, if bigger), so setup does a few dozen
//! grows.
//!
//! A spin lock guards the heap. The solver allocates short-lived vectors at
//! every node, and with the `wasm-threads` build every pool thread would
//! fight over that lock (8 threads ran slower than 1). So small blocks
//! (up to 64 KB) go through per-thread free lists, one per power-of-two size
//! class: the hot path never takes the lock. Freed blocks may land on another
//! thread's list (rayon moves results between threads); each list is capped
//! and spills back to the heap.

use core::arch::wasm32;
use core::cell::Cell;
use core::cell::UnsafeCell;
use core::ptr;
use core::sync::atomic::{AtomicBool, Ordering};
use std::alloc::{GlobalAlloc, Layout};

use dlmalloc::{Allocator, Dlmalloc};

const PAGE: usize = 65536;
const STEP: usize = 64 << 20;

struct Grow;

unsafe impl Send for Grow {}

unsafe impl Allocator for Grow {
    fn alloc(&self, size: usize) -> (*mut u8, usize, u32) {
        let pages = size.max(STEP).div_ceil(PAGE);
        let mut prev = wasm32::memory_grow(0, pages);
        if prev == usize::MAX {
            // Near the 4 GB limit a full step can fail when the request alone fits.
            let exact = size.div_ceil(PAGE);
            prev = wasm32::memory_grow(0, exact);
            if prev == usize::MAX {
                return (ptr::null_mut(), 0, 0);
            }
            return ((prev * PAGE) as *mut u8, exact * PAGE, 0);
        }
        ((prev * PAGE) as *mut u8, pages * PAGE, 0)
    }
    fn remap(&self, _ptr: *mut u8, _old: usize, _new: usize, _can_move: bool) -> *mut u8 {
        ptr::null_mut()
    }
    fn free_part(&self, _ptr: *mut u8, _old: usize, _new: usize) -> bool {
        false
    }
    fn free(&self, _ptr: *mut u8, _size: usize) -> bool {
        false
    }
    fn can_release_part(&self, _flags: u32) -> bool {
        false
    }
    fn allocates_zeros(&self) -> bool {
        true
    }
    fn page_size(&self) -> usize {
        PAGE
    }
}

pub struct WasmAlloc {
    lock: AtomicBool,
    heap: UnsafeCell<Dlmalloc<Grow>>,
}

unsafe impl Sync for WasmAlloc {}

impl WasmAlloc {
    pub const fn new() -> WasmAlloc {
        WasmAlloc { lock: AtomicBool::new(false), heap: UnsafeCell::new(Dlmalloc::new_with_allocator(Grow)) }
    }
    fn with<T>(&self, f: impl FnOnce(&mut Dlmalloc<Grow>) -> T) -> T {
        while self.lock.compare_exchange_weak(false, true, Ordering::Acquire, Ordering::Relaxed).is_err() {
            core::hint::spin_loop();
        }
        // SAFETY: the spin lock gives exclusive access to the heap.
        let out = f(unsafe { &mut *self.heap.get() });
        self.lock.store(false, Ordering::Release);
        out
    }
}

impl Default for WasmAlloc {
    fn default() -> Self {
        Self::new()
    }
}

// ---------- per-thread size-class cache ----------

/// Classes 2^4 (16 B) .. 2^16 (64 KB).
const MIN_SHIFT: u32 = 4;
const MAX_SHIFT: u32 = 16;
const CLASSES: usize = (MAX_SHIFT - MIN_SHIFT + 1) as usize;
/// Most cached bytes per class per thread before blocks go back to the heap.
const CACHE_BYTES: usize = 1 << 20;
/// Alignment every cached block gets (dlmalloc's own minimum is 8 or 16).
const CACHE_ALIGN: usize = 16;

/// Free block: the first word links to the next free block of its class.
struct Free(*mut Free);

thread_local! {
    // const-initialised Cells: touching them never allocates, so they're
    // safe to use inside the allocator.
    static HEADS: [Cell<*mut Free>; CLASSES] = const { [const { Cell::new(ptr::null_mut()) }; CLASSES] };
    static COUNTS: [Cell<usize>; CLASSES] = const { [const { Cell::new(0) }; CLASSES] };
}

/// Whether this thread's TLS block is set up. wasm-bindgen starts a new
/// thread by allocating its stack and TLS block *before* `__wasm_init_tls`,
/// while `__tls_base` is still 0; touching HEADS then would read and write
/// low memory that belongs to someone else. Taking a thread-local's address
/// reads nothing, and with a zero base that address is just its small TLS
/// offset, far below any real TLS block (which sits past the 1 MB stack).
#[inline]
fn tls_ready() -> bool {
    HEADS.with(|h| h.as_ptr() as usize >= 1 << MAX_SHIFT)
}

/// Size class of a layout, if the cache serves it.
#[inline]
fn class(l: &Layout) -> Option<usize> {
    if l.align() > CACHE_ALIGN || l.size() > 1 << MAX_SHIFT {
        return None;
    }
    let shift = l.size().max(1 << MIN_SHIFT).next_power_of_two().trailing_zeros();
    Some((shift - MIN_SHIFT) as usize)
}

#[inline]
fn class_size(c: usize) -> usize {
    1 << (c as u32 + MIN_SHIFT)
}

impl WasmAlloc {
    unsafe fn heap_alloc(&self, size: usize, align: usize) -> *mut u8 {
        self.with(|h| unsafe { h.malloc(size, align) })
    }
    unsafe fn heap_free(&self, p: *mut u8, size: usize, align: usize) {
        self.with(|h| unsafe { h.free(p, size, align) })
    }
}

unsafe impl GlobalAlloc for WasmAlloc {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let Some(c) = class(&l) else {
            return unsafe { self.heap_alloc(l.size(), l.align()) };
        };
        // Before TLS is up, take a full class-sized block from the heap so it
        // can still join a cache list when it's freed later.
        if !tls_ready() {
            return unsafe { self.heap_alloc(class_size(c), CACHE_ALIGN) };
        }
        let cached = HEADS.with(|h| {
            let head = h[c].get();
            if head.is_null() {
                return head;
            }
            // SAFETY: blocks on the list are free and at least a word long.
            h[c].set(unsafe { (*head).0 });
            COUNTS.with(|n| n[c].set(n[c].get() - 1));
            head
        });
        if !cached.is_null() {
            return cached as *mut u8;
        }
        unsafe { self.heap_alloc(class_size(c), CACHE_ALIGN) }
    }
    unsafe fn alloc_zeroed(&self, l: Layout) -> *mut u8 {
        if class(&l).is_none() {
            return self.with(|h| unsafe { h.calloc(l.size(), l.align()) });
        }
        let p = unsafe { self.alloc(l) };
        if !p.is_null() {
            unsafe { ptr::write_bytes(p, 0, l.size()) };
        }
        p
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        let Some(c) = class(&l) else {
            return unsafe { self.heap_free(p, l.size(), l.align()) };
        };
        if !tls_ready() {
            return unsafe { self.heap_free(p, class_size(c), CACHE_ALIGN) };
        }
        let kept = COUNTS.with(|n| {
            if (n[c].get() + 1) * class_size(c) > CACHE_BYTES {
                return false;
            }
            n[c].set(n[c].get() + 1);
            HEADS.with(|h| {
                let b = p as *mut Free;
                // SAFETY: the block is ours now and at least 16 bytes.
                unsafe { b.write(Free(h[c].get())) };
                h[c].set(b);
            });
            true
        });
        if !kept {
            unsafe { self.heap_free(p, class_size(c), CACHE_ALIGN) };
        }
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, new: usize) -> *mut u8 {
        let nl = unsafe { Layout::from_size_align_unchecked(new, l.align()) };
        match (class(&l), class(&nl)) {
            (Some(a), Some(b)) if a == b => p,
            (None, None) => self.with(|h| unsafe { h.realloc(p, l.size(), l.align(), new) }),
            _ => {
                let q = unsafe { self.alloc(nl) };
                if !q.is_null() {
                    unsafe {
                        ptr::copy_nonoverlapping(p, q, l.size().min(new));
                        self.dealloc(p, l);
                    }
                }
                q
            }
        }
    }
}
