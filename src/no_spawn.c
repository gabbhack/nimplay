// The compilers link Nim's osproc, but a worker has no subprocesses.
#include <errno.h>
#include <spawn.h>

int posix_spawnp(pid_t *pid, const char *path,
                 const posix_spawn_file_actions_t *actions,
                 const posix_spawnattr_t *attr,
                 char *const argv[], char *const envp[]) {
  return ENOSYS;
}
