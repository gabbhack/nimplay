## Compile one file to C in MEMFS. The worker runs Clang and LLD separately;
## never invoke an external command or interpret the program as NimScript.
import std/os
import "$nim"/compiler/[options, lineinfos, msgs, commands, condsyms, cgen,
  extccomp, idents, modulegraphs, pathutils]
when NimMajor >= 2:
  import "$nim"/compiler/pipelines
else:
  import "$nim"/compiler/[modules, passes, sem]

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

proc compileToC() =
  let conf = newConfigRef()
  conf.structuredErrorHook = onMessage
  initDefines(conf.symbols)
  conf.setCommandEarly("c")
  conf.setFromProjectName(source)
  conf.libpath = AbsoluteDir(lib)
  conf.searchPaths.add(conf.libpath)
  for subdir in stdlibDirs:
    conf.searchPaths.add(AbsoluteDir(lib / subdir))
  conf.nimcacheDir = AbsoluteDir("/out")
  conf.outDir = conf.projectPath
  conf.outFile = RelativeFile("main")
  conf.globalOptions.incl optCompileOnly
  conf.setCC("clang", unknownLineInfo)
  template option(name, value: string) =
    processSwitch(name, value, passCmd2, unknownLineInfo, conf)
  option("hints", "off")
  option("threads", "off")
  when NimMajor >= 2: option("mm", "arc")
  else: option("gc", "arc")
  # WASI has 64-bit time_t and no signals or setjmp. ARC uses goto exceptions, but
  # some releases still emit a jmp_buf field in the exception context.
  for name in ["c", "useMalloc", "noSignalHandler", "nimBuiltinSetjmp", "nimUse64BitCTime"]:
    defineSymbol(conf.symbols, name)
  if not conf.ccHasSaneOverflow:
    defineSymbol(conf.symbols, "nimEmulateOverflowChecks")

  let graph = newModuleGraph(newIdentCache(), conf)
  when NimMajor >= 2:
    setPipeLinePass(graph, CgenPass)
    compilePipelineProject(graph)
  else:
    registerPass(graph, semPass)
    registerPass(graph, cgenPass)
    compileProject(graph)
  if conf.errorCounter > 0: quit(1)
  # Keep normal program semantics while generating module cleanup. Only
  # replace the C entry point with wasi_main.c once ARC teardown is in place.
  conf.globalOptions.incl optNoMain
  cgenWriteModules(graph.backend, conf)

compileToC()
