## Compile a project in MEMFS. Only Run prepares C for the worker to link
## with WASI; other formats stop at the selected backend's output.
import std/os
import "$nim"/compiler/[options, lineinfos, msgs, commands, condsyms, cgen,
  extccomp, idents, modulegraphs, pathutils, platform]
when NimMajor >= 2:
  import "$nim"/compiler/pipelines
else:
  import "$nim"/compiler/[modules, passes, sem, jsgen]

const
  lib = "/nim/lib"
  source = "/tmp/main.nim"

when not declared(stdlibDirs): # private until Nim 1.6.8
  const stdlibDirs = ["pure", "core", "arch", "pure/collections", "pure/concurrency",
    "pure/unidecode", "impure", "wrappers", "wrappers/linenoise", "windows", "posix", "js"]

{.emit: """
#include <emscripten.h>
EM_JS(void, reportDiagnostic, (const char *file, int line, int column,
                                const char *level, const char *message), {
  Module['diagnostic']({file: UTF8ToString(file), line, column,
    level: UTF8ToString(level), message: UTF8ToString(message)});
});
""".}
proc reportDiagnostic(file: cstring; line, column: cint; level, message: cstring)
  {.importc, nodecl, gcsafe.}

proc onMessage(conf: ConfigRef; loc: TLineInfo; message: string;
               level: Severity) {.gcsafe.} =
  # `compiles(...)` can emit speculative errors while loading the standard
  # library. Never turn these into real errors or abort the outer evaluation.
  if level == Severity.Hint or conf.m.errorOutputs == {}: return
  let file = conf.toFullPath(loc.fileIndex)
  reportDiagnostic(file.cstring, loc.line.cint, loc.col.cint + 1,
                   cstring($level), message.cstring)
  # Suppress the formatted copy, but not other writes (e.g. static: echo).
  conf.writelnHook = proc (text: string) {.gcsafe.} = conf.writelnHook = nil

proc configureWasi(conf: ConfigRef) =
  conf.setCC("clang", unknownLineInfo)
  template option(name, value: string) =
    processSwitch(name, value, passCmd2, unknownLineInfo, conf)
  option("threads", "off")
  when NimMajor >= 2: option("mm", "arc")
  else: option("gc", "arc")
  # WASI has 64-bit time_t and no signals or setjmp. ARC uses goto exceptions, but
  # some releases still emit a jmp_buf field in the exception context.
  for name in ["useMalloc", "noSignalHandler", "nimBuiltinSetjmp", "nimUse64BitCTime"]:
    defineSymbol(conf.symbols, name)

proc generate(format: string) =
  let run = format == "run"
  let conf = newConfigRef()
  conf.structuredErrorHook = onMessage
  initDefines(conf.symbols)
  conf.setCommandEarly(if run: "c" else: format)
  conf.setFromProjectName(source)
  conf.libpath = AbsoluteDir(lib)
  conf.searchPaths.add(conf.libpath)
  for subdir in stdlibDirs:
    conf.searchPaths.add(AbsoluteDir(lib / subdir))
  if dirExists("/packages"):
    for kind, path in walkDir("/packages"):
      if kind == pcDir: conf.searchPaths.add(AbsoluteDir(path))
  # Nim's pkg/ lookup skips only paths under libpath. Put the project-root
  # fallback there so a missing package cannot silently resolve to a local
  # file. Normal imports canonicalize the link back to /tmp for diagnostics.
  const fallback = lib / ".project"
  createSymlink(conf.projectPath.string, fallback)
  conf.searchPaths.add(AbsoluteDir(fallback))
  conf.nimcacheDir = AbsoluteDir("/out")
  conf.outDir = conf.projectPath
  # std/compilesettings reads the output name during semantic analysis.
  let ext = if conf.backend == backendJs: ".js" else: platform.OS[conf.target.targetOS].exeExt
  conf.outFile = RelativeFile(conf.projectName & ext)
  conf.globalOptions.incl optCompileOnly
  conf.options.excl optHints
  defineSymbol(conf.symbols, $conf.backend)
  if run: configureWasi(conf)

  let graph = newModuleGraph(newIdentCache(), conf)
  when NimMajor < 2: graph.registerPass(semPass)
  if conf.backend == backendJs:
    conf.exc = excCpp
    setTarget(conf.target, osJS, cpuJS)
    defineSymbol(conf.symbols, "ecmascript")
    when NimMajor >= 2: graph.setPipelinePass(JSgenPass)
    else: graph.registerPass(JSgenPass)
  else:
    if not run:
      extccomp.initVars(conf)
      when declared(backendNif):
        if conf.backend == backendNif:
          graph.setPipelinePass(NifgenPass)
          graph.compilePipelineProject()
          if conf.errorCounter > 0: quit(1)
          return
      when NimMajor >= 2: conf.initOrcDefines()
      if conf.exc == excNone:
        conf.exc = if conf.backend == backendCpp: excCpp else: excSetjmp
    if not conf.ccHasSaneOverflow:
      defineSymbol(conf.symbols, "nimEmulateOverflowChecks")
    when NimMajor >= 2: graph.setPipelinePass(CgenPass)
    else: graph.registerPass(cgenPass)
  when NimMajor >= 2: graph.compilePipelineProject()
  else: graph.compileProject()
  if conf.errorCounter > 0: quit(1)
  if conf.backend != backendJs:
    # Keep normal program semantics while generating module cleanup. Only
    # replace the C entry point with wasi_main.c once ARC teardown is in place.
    if run: conf.globalOptions.incl optNoMain
    cgenWriteModules(graph.backend, conf)

generate(paramStr(1))
