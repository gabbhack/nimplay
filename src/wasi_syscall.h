#pragma once

// Nim's Linux profile implements std/sysrand via syscall(SYS_getrandom, ...).
// Bind only that call. WASI getentropy accepts at most 256 bytes per call;
// sysrand already loops on short reads.
#include <errno.h>
#include <sys/random.h>

#define syscall(name, ...) nim_wasi_##name(__VA_ARGS__)
static inline long nim_wasi_SYS_getrandom(void *buf, size_t len, unsigned flags) {
  if (flags != 0) {
    errno = EINVAL;
    return -1;
  }
  if (len > 256) len = 256;
  return getentropy(buf, len) == 0 ? (long)len : -1;
}
