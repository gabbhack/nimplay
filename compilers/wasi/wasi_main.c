// Older Nim releases generate a three-argument POSIX main, incompatible
// with wasi-libc's start object. Use Nim's embedding entry point instead.
extern void NimMain(void);
extern int nim_program_result;

// Nim 1.6 can define these globals even with --noMain.
__attribute__((weak)) int cmdCount;
__attribute__((weak)) char **cmdLine, **gEnv;

int main(int argc, char **argv) {
  static char *empty[] = {0};
  cmdCount = argc;
  cmdLine = argv;
  gEnv = empty;
  NimMain();
  return nim_program_result;
}
