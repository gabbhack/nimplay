## One invocation per worker. The JS host owns the lifetime of the WASM heap.
import std/os
import "$nim"/compiler/[nimeval, llstream, options, lineinfos, msgs, pathutils,
  commands, condsyms, modulegraphs, idents, platform, extccomp, cgen]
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

type ScriptError = object of CatchableError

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
  if level == Severity.Error:
    raise newException(ScriptError, message)
  # msgs.liMessage prints the formatted warning immediately after this hook.
  # Consume that write only: echo and VM stack traces also use msgWriteln.
  if level == Severity.Warning and conf.writelnHook.isNil:
    conf.writelnHook = proc (text: string) {.gcsafe.} =
      conf.writelnHook = nil

# Run the same passes as `nim --compileOnly`, without the command-line
# driver, subprocesses or external toolchain. The worker reads the main
# module from MEMFS before discarding the compiler instance.
proc generate(format: string; paths: seq[string]) =
  let conf = newConfigRef()
  conf.structuredErrorHook = onMessage
  initDefines(conf.symbols)
  conf.setCommandEarly(format)
  conf.setFromProjectName(source)
  conf.libpath = AbsoluteDir(lib)
  for path in paths: conf.searchPaths.add(AbsoluteDir(path))
  conf.nimcacheDir = AbsoluteDir("/tmp/cache")
  conf.outDir = conf.projectPath
  # Match compiler/main.setOutFile for an ordinary executable or JS target.
  # std/compilesettings reads this during semantic analysis, including for NIF.
  let ext = if conf.backend == backendJs: ".js" else: platform.OS[conf.target.targetOS].exeExt
  conf.outFile = RelativeFile(conf.projectName & ext)
  conf.globalOptions.incl optCompileOnly
  conf.options.excl optHints
  defineSymbol(conf.symbols, $conf.backend)
  let graph = newModuleGraph(newIdentCache(), conf)
  when NimMajor < 2: graph.registerPass(semPass)
  if conf.backend == backendJs:
    conf.exc = excCpp
    setTarget(conf.target, osJS, cpuJS)
    defineSymbol(conf.symbols, "ecmascript")
    when NimMajor >= 2: graph.setPipelinePass(JSgenPass)
    else: graph.registerPass(JSgenPass)
  else:
    extccomp.initVars(conf)
    if not extccomp.ccHasSaneOverflow(conf):
      defineSymbol(conf.symbols, "nimEmulateOverflowChecks")
    when declared(backendNif):
      if conf.backend == backendNif:
        graph.setPipelinePass(NifgenPass)
        graph.compilePipelineProject()
        return
    when NimMajor >= 2: conf.initOrcDefines()
    if conf.exc == excNone:
      conf.exc = if conf.backend == backendCpp: excCpp else: excSetjmp
    when NimMajor >= 2: graph.setPipelinePass(CgenPass)
    else: graph.registerPass(cgenPass)
  when NimMajor >= 2: graph.compilePipelineProject()
  else: graph.compileProject()
  if conf.backend != backendJs and conf.errorCounter == 0:
    cgenWriteModules(graph.backend, conf)

proc runScript(script, format: cstring): cint {.exportc.} =
  try:
    let code = $script
    writeFile(source, code)
    var paths = @[lib]
    for subdir in stdlibDirs:
      paths.add(lib / subdir)
    if format != nil and $format != "run":
      generate($format, paths)
      return 0
    let interpreter = createInterpreter(source, paths,
      defines = @[("nimscript", "true"), ("nimconfig", "true")])
    defer: interpreter.destroyInterpreter()
    interpreter.registerErrorHook(onMessage)
    interpreter.evalScript(llStreamOpen(code))
  except ScriptError:
    return 1
  except CatchableError as err:
    reportDiagnostic(source, 0, 0, "Error", err.msg.cstring)
    return 1

# Nim uses this path on Linux when resolving the compiler location.
createSymlink("/nim/bin/nim", "/proc/self/exe")
